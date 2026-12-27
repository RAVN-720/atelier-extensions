"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.CALIBRATION_FIXTURES = void 0;
exports.calibrationFixtures = calibrationFixtures;
exports.calibrationCorpus = calibrationCorpus;
exports.calibrationExpectations = calibrationExpectations;
exports.runCalibration = runCalibration;
const audit_json_1 = __importDefault(require("./audit.json"));
const prompt_scorer_1 = require("./prompt-scorer");
const prompt_corpus_1 = require("./prompt-corpus");
const GLOBAL = { kind: 'global_file', label: '~/.codex/AGENTS.md', source: '~/.codex/AGENTS.md', placement: 'global_always', reaches: ['chat', 'stage', 'owner', 'subagent'] };
/** The default corpus is expanded by rust/audit.rs before packaging. */
exports.CALIBRATION_FIXTURES = audit_json_1.default;
const FIXTURE_KEYS = ['contradictions', 'layering', 'duplication', 'clarity', 'sections', 'precision'];
/**
 * The set to calibrate against: the profile's `calibrationFixtures` when it holds every fixture list,
 * else the shipped synthetic set. Entries are not validated further; a malformed set fails the run.
 */
function calibrationFixtures(profile = {}) {
    const candidate = profile.calibrationFixtures;
    return candidate && typeof candidate === 'object' && FIXTURE_KEYS.every(key => Array.isArray(candidate[key]))
        ? candidate
        : exports.CALIBRATION_FIXTURES;
}
const fixtureTexts = (fixtures) => [
    ...fixtures.contradictions.flatMap(pair => [pair.a, pair.b]),
    ...fixtures.layering.map(item => item.unit),
    ...fixtures.duplication.flatMap(group => group.texts)
];
const REVIEW_NODE = { workflow: 'calibration', node: 'calibration-review' };
/** Each fixture text as one bullet in its block. */
const fixtureHash = (text) => (0, prompt_corpus_1.sectionHash)((0, prompt_corpus_1.normalizeUnit)(text), `Fixture ${(0, prompt_corpus_1.hashText)(text)} [1]`);
function fixtureBlocks(texts) {
    const blocks = new Map();
    for (const fixture of texts) {
        const existing = blocks.get(fixture.block);
        if (existing)
            existing.text += `\n## Fixture ${(0, prompt_corpus_1.hashText)(fixture.text)}\n- ${fixture.text}`;
        else
            blocks.set(fixture.block, { id: fixture.block, kind: fixture.kind, label: fixture.label, source: fixture.source, file: null, text: `## Fixture ${(0, prompt_corpus_1.hashText)(fixture.text)}\n- ${fixture.text}`, placement: fixture.placement, reaches: [...fixture.reaches], scope: {} });
    }
    return blocks;
}
/**
 * The fixtures as a corpus: each frozen fixture is a separate section in its block. A Review node's goal repeats
 * the shared Review texts and gets the review-delta note, as a live Review stage does.
 */
function calibrationCorpus(extra = [], fixtures = exports.CALIBRATION_FIXTURES) {
    const texts = fixtureTexts(fixtures), blocks = fixtureBlocks(texts);
    const review = texts.filter(fixture => fixture.block === 'shared:REVIEW').map(fixture => `## Fixture ${(0, prompt_corpus_1.hashText)(fixture.text)}\n- ${fixture.text}`).join('\n');
    blocks.set(`node:${REVIEW_NODE.node}:goal`, { id: `node:${REVIEW_NODE.node}:goal`, kind: 'node_goal', label: `${REVIEW_NODE.workflow} / Review goal`, source: 'calibration', file: null, text: review, placement: 'stage_family', reaches: ['stage'], scope: { ...REVIEW_NODE } });
    const all = [...blocks.values(), ...extra];
    return { blocks: all, units: (0, prompt_corpus_1.unitsOf)(all), globalHashes: {}, bundles: (0, prompt_corpus_1.runBundles)(all, [{ ...REVIEW_NODE, notes: ['system:review-delta'] }], []) };
}
/** A section fixture's live clarity questions, one per item; a count other than its verdicts is a fixture bug. */
function sectionQuestions(fixture) {
    const block = { id: `global:calibration:${fixture.id}`, ...GLOBAL, file: null, text: fixture.text, reaches: [...GLOBAL.reaches], scope: {} };
    const questions = (0, prompt_corpus_1.unitsOf)([block]).flatMap(prompt_scorer_1.clarityQuestions);
    if (questions.length !== fixture.expected.length)
        throw new Error(`calibration section ${fixture.id} has ${questions.length} items, expected ${fixture.expected.length}`);
    return questions;
}
/** Each expected positive as a scorer cache key, for fakes and for the live calibration. */
function calibrationExpectations(fixtures = exports.CALIBRATION_FIXTURES) {
    const unit = (text) => fixtureHash(text);
    return {
        contradictions: fixtures.contradictions.map(pair => ({ id: pair.id, run: pair.run, key: (0, prompt_scorer_1.pairKey)(unit(pair.a.text), unit(pair.b.text)), a: pair.a.text, b: pair.b.text })),
        layering: fixtures.layering.map(item => ({ id: item.id, key: unit(item.unit.text), text: item.unit.text, expected: item.expected })),
        duplication: fixtures.duplication.flatMap(group => group.texts.flatMap((a, i) => group.texts.slice(i + 1).map(b => ({ id: group.id, key: (0, prompt_scorer_1.pairKey)(unit(a.text), unit(b.text)), a: a.text, b: b.text })))),
        clarity: [
            ...fixtures.clarity.map(item => ({ id: item.id, text: item.text, expected: item.expected, where: item.where, section: undefined })),
            ...fixtures.sections.flatMap(fixture => sectionQuestions(fixture).map(({ question }, index) => ({ id: `${fixture.id}:${index}`, text: question.item.text, expected: fixture.expected[index], where: question.item.where, section: question.item.section })))
        ],
        precision: fixtures.precision.map(pair => ({ id: pair.id, key: (0, prompt_scorer_1.pairKey)(unit(pair.a.text), unit(pair.b.text)), a: pair.a.text, b: pair.b.text, expected: pair.expected }))
    };
}
/**
 * Asks Jev every fixture question once, uncached and outside the daily budget, one question per request, then
 * sends every pair Jev calls `contradicts` to the second judge (`confirm`; null confirms nothing), as a score pass
 * does. A contradiction counts toward recall when both judges say `contradicts` and its rule, searched against its
 * partner plus the units of the largest live bundle of its run kind (none without `live`) with the scorer's chunks
 * and remainder chain, picks the partner. A precision fixture passes when Jev answers its pair and the cascade does
 * not count it; the search is not asked, since in a score pass it only nominates pairs for these two judges.
 */
async function runCalibration(decide, now = Date.now(), live, tokens = (0, prompt_scorer_1.memoryTokenLimit)(), confirm = null, fixtures = exports.CALIBRATION_FIXTURES) {
    const expected = calibrationExpectations(fixtures);
    let requests = 0;
    /** The cached-form verdict, null on failure, or `retry` when the learned limit just shrank. */
    const askOne = async (question) => {
        const { request, size } = (0, prompt_scorer_1.buildRequest)([question]);
        requests++;
        try {
            const verdict = (await decide(request)).q0;
            return typeof verdict === 'string' && Object.hasOwn(question.criteria ?? prompt_scorer_1.QUESTIONS[question.kind].criteria, verdict) ? question.verdicts?.[verdict] ?? verdict : null;
        }
        catch (error) {
            // An invalid answer is a miss; any other failure aborts the run, so a dropped connection never records low recall.
            if ((0, prompt_scorer_1.isInvalidChoice)(error))
                return null;
            if (!(0, prompt_scorer_1.isMaxTokensExceeded)(error))
                throw error;
            const before = tokens.get();
            tokens.exceeded(size);
            return tokens.get() < before ? 'retry' : null;
        }
    };
    const askUntilSent = async (question) => {
        for (;;) {
            const verdict = await askOne(question);
            if (verdict !== 'retry')
                return verdict;
        }
    };
    const fixtureUnits = new Map(calibrationCorpus([], fixtures).units.map(unit => [unit.hash, unit]));
    const unitOf = (text) => fixtureUnits.get(fixtureHash(text));
    // The same pair question a score run asks, scope included.
    const askPair = (a, b) => askUntilSent((0, prompt_scorer_1.pairQuestion)(unitOf(a), unitOf(b)));
    const search = async (rule, candidates) => {
        const hits = new Set();
        for (let restart = true; restart;) {
            restart = false;
            for (const chunk of (0, prompt_scorer_1.conflictChunks)(rule, candidates, tokens.get())) {
                let found = chunk.filter(unit => hits.has(unit.hash)).length;
                for (let remainder = chunk.filter(unit => !hits.has(unit.hash)); remainder.length && found < prompt_scorer_1.PROMPT_SCORE_LIMITS.conflictHits;) {
                    const verdict = await askOne((0, prompt_scorer_1.conflictQuestion)(rule, remainder));
                    if (verdict === 'retry') {
                        restart = true;
                        break;
                    }
                    if (!verdict || !remainder.some(unit => unit.hash === verdict))
                        break;
                    hits.add(verdict);
                    found++;
                    remainder = remainder.filter(unit => unit.hash !== verdict);
                }
                if (restart)
                    break;
            }
        }
        return hits;
    };
    const recallPairs = [];
    for (const pair of expected.contradictions)
        recallPairs.push({ pair, a: unitOf(pair.a), b: unitOf(pair.b), jev: await askPair(pair.a, pair.b) });
    let layering = 0, duplication = 0;
    for (const item of expected.layering)
        if (await askUntilSent({ kind: 'layer', key: '', item: { text: item.text } }) === item.expected)
            layering++;
    for (const pair of expected.duplication)
        if (await askPair(pair.a, pair.b) === 'duplicate')
            duplication++;
    const clarityFailed = [];
    for (const item of fixtures.clarity) {
        const question = item.where !== undefined ? (0, prompt_scorer_1.routingClarityQuestion)('', item.where, item.text) : { kind: 'clarity', key: '', item: { text: item.text } };
        if (await askUntilSent(question) !== item.expected)
            clarityFailed.push(item.id);
    }
    // A section passes only when every item gets its verdict; a miss names the item.
    let clarityPassed = fixtures.clarity.length - clarityFailed.length;
    for (const fixture of fixtures.sections) {
        const missed = [];
        for (const [index, { question }] of sectionQuestions(fixture).entries())
            if (await askUntilSent(question) !== fixture.expected[index])
                missed.push(`${fixture.id}:${index}`);
        clarityFailed.push(...missed);
        if (!missed.length)
            clarityPassed++;
    }
    const precisionPairs = [];
    for (const fixture of fixtures.precision) {
        const units = (0, prompt_corpus_1.unitsOf)([...fixtureBlocks([fixture.a, fixture.b]).values()]);
        const [a, b] = [fixture.a, fixture.b].map(text => units.find(unit => unit.hash === fixtureHash(text.text)));
        precisionPairs.push({ fixture, a, b, jev: await askUntilSent((0, prompt_scorer_1.pairQuestion)(a, b)) });
    }
    // The second judge sees each pair Jev flagged, `confirmBatch` at a time; an empty answer aborts the run like a failed request.
    const flagged = [...recallPairs, ...precisionPairs].filter(pair => pair.jev === 'contradicts');
    const confirmed = new Map();
    let confirmCalls = 0;
    for (let start = 0; confirm && start < flagged.length; start += prompt_scorer_1.PROMPT_SCORE_LIMITS.confirmBatch) {
        const batch = flagged.slice(start, start + prompt_scorer_1.PROMPT_SCORE_LIMITS.confirmBatch);
        confirmCalls++;
        const verdicts = await confirm(batch.map((pair, index) => ({ id: `p${index}`, a: (0, prompt_scorer_1.scopedText)(pair.a), b: (0, prompt_scorer_1.scopedText)(pair.b) })));
        if (!Object.keys(verdicts).length)
            throw new Error('second contradiction judge unavailable');
        batch.forEach((pair, index) => { const verdict = verdicts[`p${index}`]; if (verdict)
            confirmed.set(pair, verdict); });
    }
    const counted = (pair) => confirmed.get(pair)?.verdict === 'contradicts';
    let contradictions = 0, recall = 0;
    for (const { pair, a, b } of recallPairs.filter(counted)) {
        contradictions++;
        const distractors = live ? (0, prompt_scorer_1.largestBundleUnits)(live, pair.run).filter(unit => unit.hash !== a.hash && unit.hash !== b.hash) : [];
        const candidates = [b, ...distractors].sort((x, y) => x.hash.localeCompare(y.hash));
        if ((await search(a, candidates)).has(b.hash))
            recall++;
    }
    const failed = precisionPairs.filter(pair => pair.jev === null || counted(pair)).map(pair => pair.fixture.id);
    return {
        at: now,
        contradictions: { found: contradictions, total: expected.contradictions.length },
        recall: { found: recall, total: expected.contradictions.length },
        layering: { found: layering, total: expected.layering.length },
        duplication: { found: duplication, total: expected.duplication.length },
        clarity: { passed: clarityPassed, total: fixtures.clarity.length + fixtures.sections.length, failed: clarityFailed },
        precision: { passed: expected.precision.length - failed.length, total: expected.precision.length, failed },
        contradictionJudge: recall >= 2 ? 'jev' : 'weekly_claude_pass',
        requests,
        confirmCalls
    };
}
