//! The read window must contain the peer history of the oldest eligible
//! calibration task, and the days preceding the first rolling trend bucket.
pub const DAY: f64 = 86_400_000.;
pub const PEERS: f64 = 30. * DAY;
pub const ELIGIBLE: f64 = 60. * DAY;
pub const ROLLING: f64 = 7. * DAY;
