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
    return scanUnits(text, 1);
}
/** Small enough for a pair plus question overhead at the 2k-token request floor, even in CJK. */
exports.SECTION_CHAR_BUDGET = 600;
const clarityItem = (text) => {
    const value = (0, exports.itemText)(text);
    return value.length >= MIN_UNIT_CHARS && !/^[^:]{1,40}:$/.test(value);
};
let compiled;
/** Both readers share a compiled scorer, with independent memories and callbacks. */
function scorerModule() {
    return compiled ??= new WebAssembly.Module(Buffer.from(scorer_wasm_json_1.wasm, 'base64'));
}
let reader;
function getReader() {
    const unused = () => { throw new Error('Unexpected score callback during corpus scan'); };
    return reader ??= new WebAssembly.Instance(scorerModule(), { env: { idf: unused, compare: unused, together: unused } }).exports;
}
/** Consume group metadata before its paragraph. No Wasm view survives a feed. */
function scanUnits(text, first, paragraph) {
    const rules = [];
    const groups = new Map();
    const guest = getReader();
    reader = undefined;
    const SINGLE = 0, PROSE = 2, TABLE = 3, PARAGRAPH = 4, CHUNK = 4096;
    const push = (raw, line) => {
        const value = (0, exports.itemText)(raw);
        if (value.length >= MIN_UNIT_CHARS && !/^[^:]{1,40}:$/.test(value))
            rules.push({ text: value, line });
    };
    for (let offset = 0; offset < text.length; offset += CHUNK) {
        const chunk = text.slice(offset, offset + CHUNK);
        const ptr = guest.section_text(chunk.length);
        Buffer.from(guest.memory.buffer, ptr, chunk.length * 2).write(chunk, 'utf16le');
        const size = guest.section_feed(offset === 0, offset + chunk.length === text.length);
        const spans = new Uint32Array(guest.memory.buffer, guest.spans(), size);
        for (let i = 0; i < size; i += 5) {
            const kind = spans[i], line = first + spans[i + 3];
            if (kind === PARAGRAPH) {
                paragraph?.(text.slice(spans[i + 1], spans[i + 2]), line, groups);
                groups.clear();
                continue;
            }
            if (paragraph)
                groups.set(line, { rows: spans[i + 4], line, judged: kind !== SINGLE });
            if (kind === SINGLE)
                continue;
            const raw = text.slice(spans[i + 1], spans[i + 2]).trim();
            if (kind === PROSE)
                for (const sentence of raw.split(SENTENCE_END))
                    push(sentence, line);
            else if (kind === TABLE)
                push(raw.split('|').map(cell => cell.trim()).filter(Boolean).join(' — '), line);
            else
                push(raw, line);
        }
    }
    if (guest.memory.buffer.byteLength <= 1024 * 1024)
        reader = guest;
    return rules;
}
/** Heading-delimited sections; oversized sections pack paragraphs, then lines, then whitespace/codepoints. */
function splitSections(text) {
    const out = [];
    const headings = [], occurrences = new Map();
    let section = '', start = 1, from = 0;
    const flush = (end) => {
        const raw = text.slice(from, end);
        const first = raw.search(/\S/);
        if (first < 0)
            return;
        const leading = first ? raw.lastIndexOf('\n', first) + 1 : 0;
        for (let i = 0; i < leading; i++)
            if (raw.charCodeAt(i) === 10)
                start++;
        // Avoid retaining an entire file through one small section.
        const body = raw.length - leading < text.length / 2 ? Buffer.from(raw.slice(leading), 'utf16le').toString('utf16le') : raw.slice(leading);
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
                const window = rest.slice(0, exports.SECTION_CHAR_BUDGET + 1);
                const guest = getReader(), ptr = guest.section_text(window.length);
                Buffer.from(guest.memory.buffer, ptr, window.length * 2).write(window, 'utf16le');
                const result = guest.section_cut(sentences), cut = result & 65535;
                const fragment = rest.slice(0, cut);
                append(fragment, restLine, '', judged ? itemOf(fragment, restLine) : []);
                emit();
                restLine += result >>> 16;
                rest = rest.slice(cut);
            }
            append(rest, restLine, '', judged ? itemOf(rest, restLine) : []);
        };
        // Collect intact rules before the section budget can split a sentence.
        const rules = scanUnits(body, start, (paragraph, line, groups) => {
            const rows = paragraph.split('\n');
            if (paragraph.length <= exports.SECTION_CHAR_BUDGET) {
                const items = rows.flatMap((_, index) => {
                    const group = groups.get(line + index);
                    return group?.judged ? itemOf(rows.slice(index, index + group.rows).join('\n'), group.line) : [];
                });
                append(paragraph, line, '\n\n', items);
                return;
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
        });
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
    };
    // Snapshot sparse coordinates before the shared Wasm buffer grows in flush.
    const outline = getReader();
    const size = 4096;
    for (let offset = 0; offset < text.length; offset += size) {
        const chunk = text.slice(offset, offset + size);
        const ptr = outline.section_text(chunk.length);
        Buffer.from(outline.memory.buffer, ptr, chunk.length * 2).write(chunk, 'utf16le');
        const count = outline.outline_feed(offset === 0, offset + chunk.length === text.length);
        if (!count)
            continue;
        const spans = new Uint32Array(outline.memory.buffer, outline.outline_spans(), count).slice();
        for (let i = 0; i < count; i += 2) {
            const at = spans[i], line = spans[i + 1], end = text.indexOf('\n', at);
            const heading = text.slice(at, end < 0 ? text.length : end).match(/^ {0,3}(#{1,6})\s+(.+?)\s*#*$/);
            if (!heading)
                continue;
            flush(Math.max(from, at - 1));
            headings.length = heading[1].length - 1;
            headings.push({ text: heading[2], line });
            const path = headings.filter(Boolean).map(heading => heading.text).join(' / '), count = (occurrences.get(path) ?? 0) + 1;
            occurrences.set(path, count);
            section = `${path} [${count}]`;
            start = line + 1;
            from = end < 0 ? text.length : end + 1;
        }
    }
    if (outline.memory.buffer.byteLength <= 1024 * 1024)
        reader = outline;
    flush(text.length);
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
    if (index < 0)
        return null;
    let line = 1;
    for (let i = 0; i < index; i++)
        if (content.charCodeAt(i) === 10)
            line++;
    return line;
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
/**
 * The blocks each kind of run receives together: one stage bundle per node and project it
 * runs for, one chat bundle per project (and no project), one per owner charter and per
 * subagent preamble. Linked docs, routing descriptions and the shared goals (already inside
 * node goals) are not loaded into a run as blocks of their own.
 */
function runBundles(blocks, nodes, projects) {
    // A corpus owns its index. Never cache an instance that has seen a run.
    const guest = getReader();
    reader = undefined;
    const runs = ['stage', 'chat', 'owner', 'subagent'];
    const present = new Set(), kinds = ['global_file', 'header', 'core', 'project_rules', 'repo_file', 'chat_rules'];
    const ids = new Map();
    const projectId = (name) => {
        if (name === null)
            return 1;
        if (!ids.has(name))
            ids.set(name, ids.size + 2);
        return ids.get(name);
    };
    for (let i = 0; i < blocks.length; i++) {
        const block = blocks[i], kind = kinds.indexOf(block.kind);
        present.add(block.id);
        if (kind < 0)
            continue;
        const mask = +block.reaches.includes('stage') | +block.reaches.includes('chat') << 1
            | +block.reaches.includes('owner') << 2 | +block.reaches.includes('subagent') << 3;
        const doc = block.placement === 'doc';
        const scope = block.kind === 'repo_file' ? (0, exports.reach)(block.scope) : undefined;
        if (scope) {
            for (const name of scope) {
                guest.run_add(i, kind, doc, mask, projectId(name));
                if (name === exports.NO_PROJECT)
                    guest.run_add(i, kind, doc, mask, 1);
            }
        }
        else
            guest.run_add(i, kind, doc, mask, block.kind === 'project_rules' ? projectId(block.scope.project ?? null) : 0);
    }
    const out = [];
    const bundle = (kind, parts, project, extra) => {
        const n = guest.run_load(runs.indexOf(kind), projectId(project));
        const slots = new Uint32Array(guest.memory.buffer, guest.run_slots(), n);
        const names = new Array(n);
        for (let i = 0; i < n; i++)
            names[i] = blocks[slots[i]].id;
        for (const id of extra)
            if (present.has(id))
                names.push(id);
        out.push({ id: [kind, ...parts, project ?? 'none'].filter(Boolean).join(':'), kind, project, blocks: names });
    };
    for (const node of nodes) {
        const extra = ['system:stage', ...node.notes, `node:${node.node}:goal`, `node:${node.node}:role`];
        for (const p of node.projects ?? [...projects, exports.NO_PROJECT]) {
            bundle('stage', [node.workflow, node.node], p === exports.NO_PROJECT ? null : p, extra);
        }
    }
    for (const project of [...projects, null])
        bundle('chat', [], project, []);
    for (const { kind, id } of blocks)
        if (kind === 'charter')
            bundle('owner', [id], null, [id]);
    for (const { kind, id } of blocks)
        if (kind === 'preamble')
            bundle('subagent', [id], null, [id]);
    return out;
}
