"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.reach = exports.WHERE_SHOWN = exports.SECTION_CHAR_BUDGET = exports.itemText = exports.normalizeUnit = exports.sectionHash = exports.hashText = exports.PROJECT_DESCRIPTION_BLOCK = exports.NO_PROJECT = exports.PLACEMENT_LAYER = exports.PROMPT_LAYERS = void 0;
exports.splitUnits = splitUnits;
exports.scorerModule = scorerModule;
exports.splitSections = splitSections;
exports.unitsOf = unitsOf;
exports.sameRun = sameRun;
exports.runBundles = runBundles;
const scorer_wasm_json_1 = require("./scorer-wasm.json");
const node_crypto_1 = require("node:crypto");
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
/** The rows of the layer map table in docs/agent-instructions.md, in order. A test keeps them in sync. */
exports.PROMPT_LAYERS = [
    { key: 'global', name: 'Global' },
    { key: 'system', name: 'Atelier system' },
    { key: 'project', name: 'Project' },
    { key: 'routing', name: 'Routing' },
    { key: 'stage', name: 'Stage' },
    { key: 'task', name: 'Task' }
];
/** Where a unit actually sits; each maps to one layer of the map. */
exports.PLACEMENT_LAYER = {
    global_always: 'global',
    atelier_core: 'system',
    chat_only: 'system',
    stage_all: 'system',
    run_kind: 'system',
    stage_family: 'stage',
    project: 'project',
    doc: 'project',
    routing: 'routing',
    one_stage: 'stage'
};
/** Stands for "runs with no project" in `UnitScope.projects`. */
exports.NO_PROJECT = ':none';
/** Who reads a block of each kind, as the contradiction judge is told beside the block's label. */
const AUDIENCE = {
    global_file: 'every agent run on this Mac',
    header: 'every Atelier chat, stage and owner run',
    core: 'every Atelier chat, stage and owner run',
    chat_rules: 'Atelier chats only',
    stage_rules: 'every workflow stage',
    system_note: 'the stages the engine adds it to',
    shared_goal: 'every stage built on it',
    node_goal: 'that one stage',
    node_role: 'that one stage',
    workflow_prompt: 'every stage of that workflow',
    skill: 'the stages it is bound to',
    project_rules: "that project's chats and stages",
    description: 'read when routing new work',
    repo_file: 'chats and stages in that checkout',
    doc: 'read on demand',
    charter: 'that owner run only',
    preamble: 'that subagent type only'
};
exports.PROJECT_DESCRIPTION_BLOCK = 'routing:project:';
const hashText = (text) => (0, node_crypto_1.createHash)('sha256').update(text).digest('hex').slice(0, 24);
exports.hashText = hashText;
const sectionHash = (text, heading) => (0, exports.hashText)(heading ? `${heading}\n${text}` : text);
exports.sectionHash = sectionHash;
const normalizeUnit = (text) => text.replace(/\s+/g, ' ').trim();
exports.normalizeUnit = normalizeUnit;
const MIN_UNIT_CHARS = 12;
const BULLET = /^\s*(?:[-*+]|\d+[.)])\s+/;
const SENTENCE_END = /(?<=[.!?])\s+(?=[A-Z0-9`"'(*[㐀-鿿])|(?<=[。！？；])/;
/** An item's text as one line, without its bullet marker. */
const itemText = (text) => (0, exports.normalizeUnit)(text.replace(BULLET, ''));
exports.itemText = itemText;
/** Splits instruction text into units with the 1-based line each starts on. */
function splitUnits(text) {
    const out = [];
    const lines = text.split('\n');
    let fence = false, bullet = null, prose = null, tableHeader = false;
    const push = (unit) => {
        const value = (0, exports.normalizeUnit)(unit.text.replace(BULLET, ''));
        if (value.length >= MIN_UNIT_CHARS && !/^[^:]{1,40}:$/.test(value))
            out.push({ text: value, line: unit.line });
    };
    const flushBullet = () => { if (bullet)
        push(bullet); bullet = null; };
    const flushProse = () => {
        const paragraph = prose;
        if (paragraph)
            for (const sentence of paragraph.text.split(SENTENCE_END))
                push({ text: sentence, line: paragraph.line });
        prose = null;
    };
    lines.forEach((raw, index) => {
        const line = raw.trimEnd(), lineNo = index + 1;
        if (/^\s*(```|~~~)/.test(line)) {
            flushBullet();
            flushProse();
            fence = !fence;
            return;
        }
        if (fence)
            return;
        if (!line.trim()) {
            flushBullet();
            flushProse();
            tableHeader = false;
            return;
        }
        if (/^\s*#/.test(line) || /^\s*@\S/.test(line) || /^\s*<!--/.test(line)) {
            flushBullet();
            flushProse();
            return;
        }
        if (/^\s*\|/.test(line)) {
            flushBullet();
            flushProse();
            if (/^\s*\|[\s:|-]+\|\s*$/.test(line))
                return;
            if (!tableHeader) {
                tableHeader = true;
                return;
            }
            push({ text: line.split('|').map(cell => cell.trim()).filter(Boolean).join(' — '), line: lineNo });
            return;
        }
        if (BULLET.test(line)) {
            flushBullet();
            flushProse();
            bullet = { text: line, line: lineNo };
            return;
        }
        if (bullet && /^\s{2,}\S/.test(raw)) {
            bullet.text += ` ${line.trim()}`;
            return;
        }
        flushBullet();
        if (prose)
            prose.text += ` ${line.trim()}`;
        else
            prose = { text: line.trim(), line: lineNo };
    });
    flushBullet();
    flushProse();
    return out;
}
/** Small enough for a pair plus question overhead at the 2k-token request floor, even in CJK. */
exports.SECTION_CHAR_BUDGET = 600;
const clarityItem = (text) => {
    const value = (0, exports.itemText)(text);
    return value.length >= MIN_UNIT_CHARS && !/^[^:]{1,40}:$/.test(value);
};
/**
 * Groups body lines by the `splitUnits` grammar into whole items: a bullet with its continuation, a paragraph, a table
 * row. Keyed by the 1-based start line; fence lines are in no group and blank lines end one.
 */
function lineGroups(body, firstLine) {
    const out = new Map();
    let fence = false, open = null, kind = null, tableHeader = false;
    const close = () => { open = null; kind = null; };
    const single = (lineNo, judged) => { close(); out.set(lineNo, { rows: 1, line: lineNo, judged }); };
    body.split('\n').forEach((raw, index) => {
        const line = raw.trimEnd(), lineNo = firstLine + index;
        if (/^\s*(```|~~~)/.test(line)) {
            close();
            fence = !fence;
            return;
        }
        if (fence)
            return;
        if (!line.trim()) {
            close();
            tableHeader = false;
            return;
        }
        if (/^\s*#/.test(line) || /^\s*@\S/.test(line) || /^\s*<!--/.test(line))
            return single(lineNo, false);
        if (/^\s*\|/.test(line)) {
            const separator = /^\s*\|[\s:|-]+\|\s*$/.test(line), header = !separator && !tableHeader;
            if (header)
                tableHeader = true;
            return single(lineNo, !separator && !header);
        }
        if (BULLET.test(line)) {
            close();
            open = { rows: 1, line: lineNo, judged: true };
            kind = 'bullet';
            out.set(lineNo, open);
            return;
        }
        if (open && (kind === 'prose' || /^\s{2,}\S/.test(raw))) {
            open.rows++;
            return;
        }
        close();
        open = { rows: 1, line: lineNo, judged: true };
        kind = 'prose';
        out.set(lineNo, open);
    });
    return out;
}
let compiled;
/** Both readers share a compiled scorer, with independent memories and callbacks. */
function scorerModule() {
    return compiled ??= new WebAssembly.Module(Buffer.from(scorer_wasm_json_1.wasm, 'base64'));
}
let reader;
function paragraphRanges(text) {
    if (!text.includes('\n'))
        return [0, text.length, 0];
    const unused = () => { throw new Error('Unexpected score callback during paragraph scan'); };
    const guest = reader ?? new WebAssembly.Instance(scorerModule(), { env: { idf: unused, compare: unused, together: unused } }).exports;
    reader = undefined;
    const ptr = guest.section_text(text.length);
    Buffer.from(guest.memory.buffer, ptr, text.length * 2).write(text, 'utf16le');
    const size = guest.paragraphs();
    const spans = new Uint32Array(guest.memory.buffer, guest.spans(), size);
    if (guest.memory.buffer.byteLength <= 1024 * 1024)
        reader = guest;
    return spans;
}
/** Heading-delimited sections; oversized sections pack paragraphs, then lines, then whitespace/codepoints. */
function splitSections(text) {
    const out = [];
    const headings = [], occurrences = new Map();
    let section = '', start = 1, lines = [], fence = null;
    const flush = () => {
        let leading = 0;
        while (leading < lines.length && !lines[leading].trim())
            leading++;
        start += leading;
        const body = (leading ? lines.slice(leading) : lines).join('\n');
        // Keep local rules before chunking: a budget boundary must not hide a long sentence.
        const rules = splitUnits(body).map(rule => ({ ...rule, line: start + rule.line - 1 }));
        const groups = lineGroups(body, start);
        const pieces = [];
        let chunk = '', chunkLine = start, chunkItems = [];
        const emit = () => { if (chunk.trim())
            pieces.push({ text: chunk.trim(), line: chunkLine, items: chunkItems }); chunk = ''; chunkItems = []; };
        const append = (part, line, separator, items = []) => {
            if (!part.trim())
                return;
            if (chunk && chunk.length + separator.length + part.length > exports.SECTION_CHAR_BUDGET)
                emit();
            if (!chunk)
                chunkLine = line;
            chunk += (chunk ? separator : '') + part;
            chunkItems.push(...items);
        };
        const itemOf = (text, line) => clarityItem(text) ? [{ text: text.trim(), line }] : [];
        /** Cuts an oversized part at its last sentence end within budget (`sentences`), else its last whitespace, else a codepoint. */
        const cutAll = (part, line, sentences, judged) => {
            emit();
            let rest = part, restLine = line;
            while (rest.length > exports.SECTION_CHAR_BUDGET) {
                let cut = 0;
                if (sentences)
                    for (const match of rest.matchAll(new RegExp(SENTENCE_END.source, 'g'))) {
                        const end = match.index + match[0].length;
                        if (end > exports.SECTION_CHAR_BUDGET)
                            break;
                        if (match.index > 0)
                            cut = end;
                    }
                if (!cut) {
                    cut = rest.lastIndexOf(' ', exports.SECTION_CHAR_BUDGET);
                    if (cut < exports.SECTION_CHAR_BUDGET / 2)
                        cut = exports.SECTION_CHAR_BUDGET;
                    if (/[\uD800-\uDBFF]/.test(rest[cut - 1]))
                        cut--;
                }
                const fragment = rest.slice(0, cut);
                append(fragment, restLine, '', judged ? itemOf(fragment, restLine) : []);
                emit();
                restLine += fragment.split('\n').length - 1;
                rest = rest.slice(cut);
            }
            append(rest, restLine, '', judged ? itemOf(rest, restLine) : []);
        };
        const spans = paragraphRanges(body);
        for (let p = 0; p < spans.length; p += 3) {
            const paragraph = body.slice(spans[p], spans[p + 1]), line = start + spans[p + 2];
            const rows = paragraph.split('\n');
            if (paragraph.length <= exports.SECTION_CHAR_BUDGET) {
                const items = rows.flatMap((_, index) => {
                    const group = groups.get(line + index);
                    return group?.judged ? itemOf(rows.slice(index, index + group.rows).join('\n'), group.line) : [];
                });
                append(paragraph, line, '\n\n', items);
                continue;
            }
            // Oversized: pack whole items, cutting a long one at sentence ends; fence lines keep the row path.
            emit();
            for (let index = 0; index < rows.length;) {
                const group = groups.get(line + index), count = group?.rows ?? 1;
                const part = rows.slice(index, index + count).join('\n'), judged = group?.judged ?? false;
                if (part.length <= exports.SECTION_CHAR_BUDGET)
                    append(part, line + index, '\n', judged ? itemOf(part, line + index) : []);
                else
                    cutAll(part, line + index, group !== undefined, judged);
                index += count;
            }
            emit();
        }
        emit();
        // Both sequences are ordered by source line. An equal boundary
        // belongs to the later piece, including repeated starts on long rows.
        let nextRule = 0;
        for (let i = 0; i < pieces.length; i++) {
            const piece = pieces[i];
            while (nextRule < rules.length && rules[nextRule].line < piece.line)
                nextRule++;
            const first = nextRule, stop = pieces[i + 1]?.line ?? Infinity;
            while (nextRule < rules.length && rules[nextRule].line < stop)
                nextRule++;
            const local = rules.slice(first, nextRule);
            // A single rule keeps its normalized text; multiple items retain Markdown boundaries for the judge.
            const single = pieces.length === 1 && local.length === 1 && (0, exports.normalizeUnit)(body.replace(BULLET, '')) === local[0].text;
            out.push({ text: single ? local[0].text : piece.text, line: piece.line, section, context: headings.filter(Boolean).map(heading => ({ ...heading })), ...(i === 0 ? { original: body } : {}), rules: local,
                items: single ? [{ text: local[0].text, line: local[0].line }] : piece.items });
        }
        lines = [];
    };
    text.split('\n').forEach((line, index) => {
        const marker = line.match(/^\s*(`{3,}|~{3,})/);
        if (marker) {
            if (!fence)
                fence = marker[1];
            else if (fence[0] === marker[1][0] && marker[1].length >= fence.length && !line.slice(marker[0].length).trim())
                fence = null;
        }
        const heading = !fence && line.match(/^ {0,3}(#{1,6})\s+(.+?)\s*#*$/);
        if (heading) {
            flush();
            headings.length = heading[1].length - 1;
            headings.push({ text: heading[2], line: index + 1 });
            const path = headings.filter(Boolean).map(heading => heading.text).join(' / '), count = (occurrences.get(path) ?? 0) + 1;
            occurrences.set(path, count);
            section = `${path} [${count}]`;
            start = index + 2;
        }
        else {
            if (!lines.length)
                start = index + 1;
            lines.push(line);
        }
    });
    flush();
    return out;
}
const readText = (path) => { try {
    return (0, node_fs_1.readFileSync)(path, 'utf8');
}
catch {
    return null;
} };
/** Line of a code constant's unit in its file, so a finding names file:line. */
function codeLine(repoRoot, file, text, cache) {
    if (!repoRoot)
        return null;
    if (!cache.has(file))
        cache.set(file, readText((0, node_path_1.join)(repoRoot, file)));
    const content = cache.get(file);
    if (!content)
        return null;
    const probe = text.slice(0, 50).replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
    const index = content.indexOf(probe);
    return index < 0 ? null : content.slice(0, index).split('\n').length;
}
/** Block entries shown in a unit's `where`; the rest are counted. */
exports.WHERE_SHOWN = 3;
const whereOf = (entries) => {
    const shown = entries.slice(0, exports.WHERE_SHOWN).join('; ');
    return (entries.length > exports.WHERE_SHOWN ? `${shown}; +${entries.length - exports.WHERE_SHOWN} more` : shown).replace(/[[\]]/g, '');
};
/** Units, merged by text and heading context: one rule sitting in several blocks keeps every source, the widest placement first. */
function unitsOf(blocks, repoRoot = null) {
    const byHash = new Map(), files = new Map(), wheres = new Map();
    for (const block of blocks) {
        for (const piece of splitSections(block.rules ?? block.text)) {
            const section = [...(block.context ?? []).map(heading => heading.text), piece.section].filter(Boolean).join(' / ');
            const hash = (0, exports.sectionHash)(piece.text, section);
            const entry = `${block.label}${piece.section ? ` / ${piece.section}` : ''}: ${AUDIENCE[block.kind]}`, entries = wheres.get(hash);
            if (!entries)
                wheres.set(hash, [entry]);
            else if (!entries.includes(entry))
                entries.push(entry);
            const sourceAt = (line, text) => {
                if (!block.file)
                    return block.source;
                if (!block.source.includes('#'))
                    return `${block.file}:${line}`;
                const code = codeLine(repoRoot, block.file, text, files);
                return code ? `${block.file}:${code}` : block.source;
            };
            const source = sourceAt(piece.line, piece.text);
            const sectionKey = `${block.source}::${section}`;
            const rules = piece.rules.map(rule => ({ text: rule.text, source: sourceAt(rule.line, rule.text) }));
            const items = piece.items.map(item => ({ text: item.text, source: sourceAt(item.line, (0, exports.itemText)(item.text)) }));
            const retention = piece.original === undefined ? [] : [{ text: piece.original, source, section: sectionKey,
                    context: [...(block.context ?? []), ...piece.context.map(heading => ({ text: heading.text, source: sourceAt(heading.line, heading.text) }))] }];
            const existing = byHash.get(hash);
            if (!existing) {
                byHash.set(hash, { hash, text: piece.text, layer: exports.PLACEMENT_LAYER[block.placement], placement: block.placement, sources: [source], blocks: [block.id], files: [block.file], reaches: [...block.reaches], scope: { ...block.scope }, where: '', previousSources: block.previousSources, sections: [sectionKey], retention, rules, items });
                continue;
            }
            existing.retention?.push(...retention);
            existing.sections = [...new Set([...existing.sections ?? [], sectionKey])];
            if (block.previousSources?.length)
                existing.previousSources = [...new Set([...(existing.previousSources ?? []), ...block.previousSources])];
            existing.rules?.push(...rules.filter(rule => !existing.rules?.some(old => old.text === rule.text && old.source === rule.source)));
            existing.items?.push(...items.filter(item => !existing.items?.some(old => old.text === item.text && old.source === item.source)));
            if (!existing.blocks.includes(block.id)) {
                existing.sources.push(source);
                existing.blocks.push(block.id);
                existing.files.push(block.file);
            }
            existing.reaches = [...new Set([...existing.reaches, ...block.reaches])];
            for (const key of ['workflow', 'node'])
                if (existing.scope[key] !== block.scope[key])
                    delete existing.scope[key];
            // A unit in several scoped blocks reaches the union of their projects; one unscoped copy reaches every project.
            if (existing.scope.project !== block.scope.project || existing.scope.projects || block.scope.projects) {
                const a = (0, exports.reach)(existing.scope), b = (0, exports.reach)(block.scope);
                delete existing.scope.project;
                if (a && b) {
                    const union = [...new Set([...a, ...b])].sort();
                    if (union.length === 1)
                        existing.scope.project = union[0];
                    else
                        existing.scope.projects = union;
                }
                else
                    delete existing.scope.projects;
            }
        }
    }
    for (const unit of byHash.values())
        unit.where = whereOf(wheres.get(unit.hash) ?? []);
    return [...byHash.values()];
}
/** The projects whose runs a scope reaches; undefined means every project. */
const reach = (scope) => scope.project ? [scope.project] : scope.projects;
exports.reach = reach;
/** Two units can collide only when one run receives both. */
function sameRun(a, b) {
    if (!a.reaches.some(kind => b.reaches.includes(kind)))
        return false;
    if (!['project', 'workflow', 'node'].every(key => !a.scope[key] || !b.scope[key] || a.scope[key] === b.scope[key]))
        return false;
    const pa = (0, exports.reach)(a.scope), pb = (0, exports.reach)(b.scope);
    return !pa || !pb || pa.some(project => pb.includes(project));
}
const reachesProject = (scope, project) => { const projects = (0, exports.reach)(scope); return !projects || projects.includes(project ?? exports.NO_PROJECT); };
/**
 * The blocks each kind of run receives together: one stage bundle per node and project it
 * runs for, one chat bundle per project (and no project), one per owner charter and per
 * subagent preamble. Linked docs, routing descriptions and the shared goals (already inside
 * node goals) are not loaded into a run as blocks of their own.
 */
function runBundles(blocks, nodes, projects) {
    const present = new Set(blocks.map(block => block.id));
    const of = (kind, test) => blocks.filter(block => block.reaches.includes(kind) && block.placement !== 'doc' && test(block)).map(block => block.id);
    const base = (kind, project) => of(kind, block => block.kind === 'global_file' || block.kind === 'header' || block.kind === 'core'
        || (block.kind === 'project_rules' && block.scope.project === project && project !== null)
        || (block.kind === 'repo_file' && reachesProject(block.scope, project)));
    const bundle = (kind, parts, project, ids) => ({ id: [kind, ...parts, project ?? 'none'].filter(Boolean).join(':'), kind, project, blocks: ids.filter(id => present.has(id)) });
    const out = [];
    for (const node of nodes) {
        for (const p of node.projects ?? [...projects, exports.NO_PROJECT]) {
            const project = p === exports.NO_PROJECT ? null : p;
            out.push(bundle('stage', [node.workflow, node.node], project, [...base('stage', project), 'system:stage', ...node.notes, `node:${node.node}:goal`, `node:${node.node}:role`]));
        }
    }
    for (const project of [...projects, null])
        out.push(bundle('chat', [], project, [...base('chat', project), ...of('chat', block => block.kind === 'chat_rules')]));
    for (const charter of blocks.filter(block => block.kind === 'charter'))
        out.push(bundle('owner', [charter.id], null, [...base('owner', null), ...of('chat', block => block.kind === 'chat_rules'), charter.id]));
    for (const preamble of blocks.filter(block => block.kind === 'preamble')) {
        out.push(bundle('subagent', [preamble.id], null, [...of('subagent', block => block.kind === 'global_file'), preamble.id]));
    }
    return out;
}
