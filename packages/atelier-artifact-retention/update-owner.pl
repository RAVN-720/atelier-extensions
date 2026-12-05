#!/usr/bin/perl
use strict;
use warnings;
use Fcntl qw(:flock F_SETFD);
use Errno qw(EAGAIN EWOULDBLOCK EINTR);

# FD 3 is a duplicate of Node's open file description. The file is permanent;
# only closing the last inherited descriptor releases its kernel-owned lock.
open(my $lock, '+<&=3') or die "Missing update lock descriptor: $!\n";
my $mode = shift @ARGV // '';
if ($mode eq 'acquire') {
    unless (flock($lock, LOCK_EX | LOCK_NB)) {
        exit 73 if $! == EAGAIN || $! == EWOULDBLOCK;
        die "Cannot lock updater: $!\n";
    }
    exit 0;
}
die "Unknown update lock operation\n" unless $mode eq 'run' && @ARGV;

# Both the guardian and command inherit ownership. The guardian protects
# commands that close extra descriptors themselves. A stopped/late child
# already holds FD 3 before it executes any user code, so there is no marker
# publication window and no pathname from an old owner to mutate.
$^F = 3;
fcntl($lock, F_SETFD, 0) or die "Cannot inherit update lock: $!\n";
# Install before fork, including cancellation arriving before the PID exists.
my $pid;
my %pending;
for my $signal (qw(TERM INT HUP)) {
    $SIG{$signal} = sub {
        if ($pid) { kill $signal, $pid; }
        else { $pending{$signal} = 1; }
    };
}
$pid = fork();
die "Cannot fork update command: $!\n" unless defined $pid;
if ($pid == 0) {
    $SIG{$_} = 'DEFAULT' for qw(TERM INT HUP);
    exec { $ARGV[0] } @ARGV or die "Cannot execute update command: $!\n";
}
# execFileSync timeouts signal the guardian. Forward cancellation but retain
# ownership until the command exits, even if it closed its own extra FDs.
kill $_, $pid for keys %pending;
while (waitpid($pid, 0) < 0) { next if $! == EINTR; die "Cannot wait for update command: $!\n"; }
exit(($? & 127) ? 128 + ($? & 127) : $? >> 8);
