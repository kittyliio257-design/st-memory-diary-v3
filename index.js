/**
 * 记忆小本 Pro · Memory Engine v3 (SillyTavern 单次生成高阶记忆内核)
 *
 * 融合 GitHub 顶流酒馆记忆方案精华（零额外 API，随正文一次生成）：
 * 1. 故事时间锚点 + 相对时间自动换算（借鉴 Horae：自动算出“昨天 / 3天前 / 2周前”，根治时间错乱）
 * 2. 多维防穿帮档案 + 在场过滤（借鉴 Horae & 记忆表格：人物衣装/心情/关系、场景特征、物品增减，仅注入在场人物省 Token）
 * 3. 零 API 两跳关联图谱（借鉴 STARmem / MAGMA-lite：BM25+ 种子 + 同实体/同主题/同日时间线 2 跳扩散，顺藤摸瓜联想旧事）
 * 4. 自动去重合并 + 重要度巩固（Jaccard >= 0.65 自动合并升级，防 200 楼后记忆垃圾膨胀）
 * 5. 全局宏 {{memory_diary}} + 自动深度注入双模式 + 100% 兼容 Swipe / 删楼 / 改楼
 */

const MODULE_NAME = 'st_memory_notebook';

const DEFAULT_PROMPTS = {
  companion: `【隐形记忆协议 · 日常陪伴 Pro】
请先完全沉浸、自然流畅地写完本轮正文，绝对不要在正文中提及记忆系统或破坏氛围。
正文全部结束后，另起一行，用 <mem_note> 和 </mem_note> 输出本轮【真正新增或变化】的精炼记录（无变化直接输出 <mem_note></mem_note>）：
- TIME: 仅在时间/地点/在场人物变化时写，格式：TIME: 第X天 | 时段(如周五傍晚) | 地点=滨海长椅 | 在场=陆沉舟, 你
- CHAR: 仅写发生变化的在场人物，格式：CHAR: 人物名 | 衣装=... | 心情=... | 关系=...
- SCENE: 新地点值得记住的固定环境特征（仅首次或变化时写），格式：SCENE: 地点名 | 特征简述
- ITEM+: 获得/赠送/出现的关键物品，格式：ITEM+: 物品名 | 归属=你 | 关键 | 一句话来源
- ITEM-: 已消耗/丢失/用完的物品，格式：ITEM-: 物品名
- CORE: 不可逆的重要转折、称呼变化、告白、秘密或信物，格式：CORE: [标签1, 标签2] 30字内简述
- MEM: 值得记住的日常进展、喜好或细节，格式：MEM: [标签1, 标签2] 30字内简述
- PROMISE+: 新约定或未解伏笔，格式：PROMISE+: 简述
- PROMISE-: 已兑现的约定（写关键词即可），格式：PROMISE-: 关键词`,

  story: `【隐形记忆协议 · 长篇剧情 Pro】
请先高质量写完本轮剧情正文，不要在正文中提及记忆协议。
正文全部结束后，另起一行，用 <mem_note> 和 </mem_note> 输出本轮【真正推进或变化】的精炼记录（无进展则输出 <mem_note></mem_note>）：
- TIME: 时间/地点/在场人物变化时写，格式：TIME: 第X天 | 时段 | 地点=... | 在场=人物A, 人物B
- CHAR: 在场角色衣装/伤势/情绪/立场变化时写，格式：CHAR: 角色名 | 衣装=... | 状态=... | 关系=...
- SCENE: 重要地点的固定结构与线索特征，格式：SCENE: 地点名 | 特征简述
- ITEM+: 获得的关键道具或线索物，格式：ITEM+: 物品名 | 归属=... | 关键 | 用途或来源
- ITEM-: 已消耗/损毁/交出的物品，格式：ITEM-: 物品名
- CORE: 重大剧情转折、核心秘密、阵营剧变，格式：CORE: [人物/地点, 标签] 35字内简述
- MEM: 关键线索、新登场人物或阶段事件，格式：MEM: [标签1, 标签2] 35字内简述
- PROMISE+: 新任务目标、约定或未解悬念，格式：PROMISE+: 简述
- PROMISE-: 已完成的任务或已揭晓伏笔，格式：PROMISE-: 关键词`,
};

const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  preset: 'companion',
  injectMode: 'auto', // 'auto' | 'macro'
  recentLimit: 5,
  recallLimit: 4,
  injectDepth: 1,
  showMessageStamp: true,
  customPrompt: '',
});

const STOP_BIGRAMS = new Set([
  '的是', '了我', '不是', '一个', '什么', '怎么', '可以', '没有', '觉得', '自己',
  '我们', '你们', '他们', '她们', '这个', '那个', '现在', '已经', '还是', '因为',
  '所以', '但是', '如果', '知道', '时候', '看着', '说道', '轻轻', '微微', '一下',
  '一点', '有点', '真的', '其实', '不过', '然后', '接着', '突然', '慢慢', '似乎',
]);

const DOODLES = {
  bow: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 12c-2.5-3.5-7-4.5-8-1.5s2 5.5 8 1.5Z"/><path d="M12 12c2.5-3.5 7-4.5 8-1.5s-2 5.5-8 1.5Z"/><circle cx="12" cy="12" r="2" fill="currentColor"/><path d="M10.5 14 8 20"/><path d="M13.5 14 16 20"/></svg>`,
  tulip: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21v-8"/><path d="M12 17c-3 0-5-1.5-5-4"/><path d="M12 17c3 0 5-1.5 5-4"/><path d="M7 7.5C7 11 9.2 13 12 13s5-2 5-5.5c0-1.8-.6-3.2-1.5-4.2L13.8 6 12 3.2 10.2 6 8.5 3.3C7.6 4.3 7 5.7 7 7.5Z"/></svg>`,
  moon: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5Z"/><path d="M17 4v3"/><path d="M15.5 5.5h3"/></svg>`,
  star: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2.5 15 8.6 21.6 9.5 16.8 14.1 18 20.7 12 17.6 6 20.7 7.2 14.1 2.4 9.5 9 8.6 12 2.5"/></svg>`,
  starFill: `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2.5 15 8.6 21.6 9.5 16.8 14.1 18 20.7 12 17.6 6 20.7 7.2 14.1 2.4 9.5 9 8.6 12 2.5"/></svg>`,
  sliders: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>`,
  close: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`,
  search: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`,
  edit: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>`,
  trash: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>`,
  plus: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="M5 12h14"/></svg>`,
  check: `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
  feather: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z"/><line x1="16" y1="8" x2="2" y2="22"/></svg>`,
};

const uiState = {
  isOpen: false,
  activeTab: 'now', // 'now' | 'episodes' | 'promises'
  inSettings: false,
  epFilter: 'all',
  searchQuery: '',
  addingKind: null,
  editingId: null,
  showPromptPreview: false,
  showPromptEditor: false,
  showTrace: false,
  lastRecallMap: new Map(), // id -> { hop, reason, score }
  lastTraces: [],
  hasUnread: false,
  cachedMemory: null,
};

// ---------------------------------------------------------------------------
// 1. Settings & Chat Metadata
// ---------------------------------------------------------------------------

function getContextSafe() {
  return globalThis.SillyTavern?.getContext?.() || null;
}

function getSettings() {
  const ctx = getContextSafe();
  if (!ctx?.extensionSettings) return { ...DEFAULT_SETTINGS };
  if (!ctx.extensionSettings[MODULE_NAME]) {
    ctx.extensionSettings[MODULE_NAME] = structuredClone(DEFAULT_SETTINGS);
  }
  const s = ctx.extensionSettings[MODULE_NAME];
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    if (!Object.hasOwn(s, k)) s[k] = v;
  }
  return s;
}

function saveSettings() {
  getContextSafe()?.saveSettingsDebounced?.();
}

function getManualOverrides() {
  const ctx = getContextSafe();
  const meta = ctx?.chatMetadata;
  const empty = {
    pinnedIds: {},
    deletedIds: {},
    editedEpisodes: {},
    resolvedOverrides: {},
    manualEpisodes: [],
    manualPromises: [],
  };
  if (!meta) return empty;
  if (!meta[MODULE_NAME]) meta[MODULE_NAME] = empty;
  return meta[MODULE_NAME];
}

async function persistOverrides() {
  try {
    await getContextSafe()?.saveMetadata?.();
  } catch (err) {
    console.warn(`[${MODULE_NAME}] saveMetadata failed:`, err);
  }
}

// ---------------------------------------------------------------------------
// 2. Story Time Anchor & Relative Time Calculator (Horae-inspired)
// ---------------------------------------------------------------------------

function parseDayNumber(str, currentDay) {
  if (!str) return null;
  const s = str.trim();
  const mDay = s.match(/(?:第\s*(\d+)\s*天|day\s*(\d+))/i);
  if (mDay) return Number(mDay[1] || mDay[2]);
  if (/次日|第二天|明天/.test(s)) return currentDay + 1;
  const mAfter = s.match(/(\d+)\s*天后/);
  if (mAfter) return currentDay + Number(mAfter[1]);
  const mWeekAfter = s.match(/(\d+)\s*周后/);
  if (mWeekAfter) return currentDay + Number(mWeekAfter[1]) * 7;
  return null;
}

function formatRelativeTime(eventDay, currentDay, period) {
  if (!Number.isFinite(eventDay) || !Number.isFinite(currentDay)) {
    return period || '';
  }
  const diff = currentDay - eventDay;
  let rel = '';
  if (diff <= 0) rel = '今天';
  else if (diff === 1) rel = '昨天';
  else if (diff === 2) rel = '前天';
  else if (diff < 7) rel = `${diff}天前`;
  else if (diff < 28) rel = `${Math.round(diff / 7)}周前`;
  else rel = `${Math.round(diff / 30)}个月前`;
  return period ? `${rel}·${period}` : rel;
}

// ---------------------------------------------------------------------------
// 3. Multi-Dimensional Single-Pass Parser
// ---------------------------------------------------------------------------

const MEM_BLOCK_CLOSED_RE = /<(?:mem_note|mem)>([\s\S]*?)<\/(?:mem_note|mem)>/gi;
const MEM_BLOCK_OPEN_TAIL_RE = /<(?:mem_note|mem)>[\s\S]*$/i;

function stripMemTags(text) {
  if (typeof text !== 'string' || !text) return '';
  return text
    .replace(MEM_BLOCK_CLOSED_RE, '')
    .replace(MEM_BLOCK_OPEN_TAIL_RE, '')
    .replace(/\n{3,}$/g, '\n\n')
    .trimEnd();
}

function extractMemBlocks(text) {
  if (typeof text !== 'string' || !text) return [];
  const blocks = [];
  let match;
  const closedRe = /<(?:mem_note|mem)>([\s\S]*?)<\/(?:mem_note|mem)>/gi;
  let consumedUntil = 0;
  while ((match = closedRe.exec(text)) !== null) {
    blocks.push(match[1].trim());
    consumedUntil = match.index + match[0].length;
  }
  const tail = text.slice(consumedUntil);
  const openMatch = tail.match(/<(?:mem_note|mem)>([\s\S]*)$/i);
  if (openMatch && openMatch[1].trim()) blocks.push(openMatch[1].trim());
  return blocks;
}

function parseTagPrefix(raw) {
  const m = raw.match(/^\s*[\[【]([^\]】]+)[\]】]\s*(.+)$/);
  if (!m) return { tags: [], text: raw.trim() };
  const tags = m[1]
    .split(/[,，、|｜/]+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 6);
  return { tags, text: m[2].trim() };
}

function parseMemPatch(rawBlock) {
  const patch = {
    timeUpdate: null,
    charUpdates: [],
    sceneUpdates: [],
    itemsAdd: [],
    itemsRemove: [],
    episodes: [],
    promisesAdd: [],
    promisesDone: [],
  };
  if (!rawBlock) return patch;

  const lines = rawBlock
    .split(/\r?\n/)
    .map((l) => l.replace(/^[-*•\d.\s]+/, '').trim())
    .filter(Boolean);

  for (const line of lines) {
    const colonIdx = line.search(/[:：]/);
    if (colonIdx === -1) continue;
    const prefix = line.slice(0, colonIdx).trim().toUpperCase();
    const body = line.slice(colonIdx + 1).trim();
    if (!body) continue;

    if (['TIME', 'NOW', 'STATE', '时间', '此时', '状态'].includes(prefix)) {
      const segs = body.split(/[|｜;；]+/).map((p) => p.trim()).filter(Boolean);
      const tu = patch.timeUpdate || {};
      for (const seg of segs) {
        const eqIdx = seg.search(/[=＝:：]/);
        if (eqIdx === -1) {
          if (/(?:第\s*\d+\s*天|day\s*\d+|次日|\d+天后)/i.test(seg)) tu.dayRaw = seg;
          else tu.period = seg;
        } else {
          const k = seg.slice(0, eqIdx).trim();
          const v = seg.slice(eqIdx + 1).trim();
          if (['地点', '场景', 'location'].includes(k.toLowerCase())) tu.location = v;
          else if (['时间', '时段', 'time'].includes(k.toLowerCase())) tu.period = v;
          else if (['在场', '人物', 'present'].includes(k.toLowerCase())) {
            tu.present = v.split(/[,，、/]+/).map((x) => x.trim()).filter(Boolean);
          } else if (['天数', 'day'].includes(k.toLowerCase())) {
            tu.dayRaw = v;
          }
        }
      }
      patch.timeUpdate = tu;
    } else if (['CHAR', '人物', '角色'].includes(prefix)) {
      const segs = body.split(/[|｜;；]+/).map((p) => p.trim()).filter(Boolean);
      if (!segs.length) continue;
      const name = segs[0].replace(/^(?:姓名|名字|角色)[=＝:：]/, '').trim();
      if (!name) continue;
      const attrs = {};
      for (let i = 1; i < segs.length; i++) {
        const eqIdx = segs[i].search(/[=＝:：]/);
        if (eqIdx === -1) continue;
        const k = segs[i].slice(0, eqIdx).trim();
        const v = segs[i].slice(eqIdx + 1).trim();
        if (k && v) attrs[k] = v;
      }
      patch.charUpdates.push({ name, attrs });
    } else if (['SCENE', '场景', '地点'].includes(prefix)) {
      const segs = body.split(/[|｜]+/).map((p) => p.trim()).filter(Boolean);
      if (segs.length >= 2) {
        patch.sceneUpdates.push({ name: segs[0], detail: segs.slice(1).join('；') });
      }
    } else if (['ITEM+', '物品+', '道具+'].includes(prefix)) {
      const segs = body.split(/[|｜]+/).map((p) => p.trim()).filter(Boolean);
      if (!segs.length) continue;
      const item = { name: segs[0], owner: '', tier: '普通', note: '' };
      for (let i = 1; i < segs.length; i++) {
        const s = segs[i];
        if (/^归属[=＝:：]/.test(s)) item.owner = s.replace(/^归属[=＝:：]/, '').trim();
        else if (/关键|重要|核心/.test(s) && s.length <= 4) item.tier = '关键';
        else item.note = item.note ? `${item.note}，${s}` : s;
      }
      patch.itemsAdd.push(item);
    } else if (['ITEM-', '物品-', '消耗'].includes(prefix)) {
      patch.itemsRemove.push(body);
    } else if (['CORE', '核心', '心动', '珍藏'].includes(prefix)) {
      const { tags, text } = parseTagPrefix(body);
      if (text) patch.episodes.push({ isCore: true, tags, text });
    } else if (['MEM', 'EVENT', '回忆', '事件', '记事'].includes(prefix)) {
      const { tags, text } = parseTagPrefix(body);
      if (text) patch.episodes.push({ isCore: false, tags, text });
    } else if (['PROMISE+', 'HOOK+', '约定+', '伏笔+', '约定'].includes(prefix)) {
      patch.promisesAdd.push(body);
    } else if (['PROMISE-', 'HOOK-', 'DONE', '完成', '兑现', '约定-'].includes(prefix)) {
      patch.promisesDone.push(body);
    }
  }
  return patch;
}

// ---------------------------------------------------------------------------
// 4. Tokenization & Jaccard Similarity (for Consolidation & BM25+)
// ---------------------------------------------------------------------------

function extractTokens(text) {
  if (!text) return { bigrams: new Set(), unigrams: new Set(), words: new Set() };
  const clean = text.toLowerCase();
  const words = new Set(clean.match(/[a-z0-9]{2,}/g) || []);
  const bigrams = new Set();
  const unigrams = new Set();
  const cjkRuns = clean.match(/[\u4e00-\u9fff]+/g) || [];
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length; i++) {
      unigrams.add(run[i]);
      if (i + 1 < run.length) {
        const bg = run.slice(i, i + 2);
        if (!STOP_BIGRAMS.has(bg)) bigrams.add(bg);
      }
    }
  }
  return { bigrams, unigrams, words };
}

function jaccardSimilarity(textA, textB) {
  const a = extractTokens(textA);
  const b = extractTokens(textB);
  const setA = new Set([...a.bigrams, ...a.words]);
  const setB = new Set([...b.bigrams, ...b.words]);
  if (!setA.size || !setB.size) return 0;
  let inter = 0;
  for (const x of setA) if (setB.has(x)) inter++;
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

// ---------------------------------------------------------------------------
// 5. Event-Sourced Replay + Auto-Consolidation + Typed Graph Builder
// ---------------------------------------------------------------------------

function rebuildMemoryState() {
  const ctx = getContextSafe();
  const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
  const overrides = getManualOverrides();

  const clock = { day: 1, period: '', location: '', present: [] };
  const characters = new Map(); // name -> { name, attrs, lastSeenDay }
  const scenes = new Map();     // location -> { name, detail }
  const items = new Map();      // name -> { name, owner, tier, note, status }
  const episodes = [];
  const promises = [];
  const perFloorSummary = new Map();

  for (let i = 0; i < chat.length; i++) {
    const msg = chat[i];
    if (!msg || msg.is_system) continue;
    const blocks = extractMemBlocks(typeof msg.mes === 'string' ? msg.mes : '');
    if (!blocks.length) continue;

    const swipeId = Number.isInteger(msg.swipe_id) ? msg.swipe_id : 0;
    let touched = 0;

    blocks.forEach((blk, bIdx) => {
      const patch = parseMemPatch(blk);

      // 1) Story clock & present roster
      if (patch.timeUpdate) {
        const tu = patch.timeUpdate;
        if (tu.dayRaw) {
          const parsed = parseDayNumber(tu.dayRaw, clock.day);
          if (parsed !== null) clock.day = parsed;
        }
        if (tu.period) clock.period = tu.period;
        if (tu.location) clock.location = tu.location;
        if (tu.present?.length) clock.present = tu.present;
        touched++;
      }

      // 2) Characters (outfit, mood, relation)
      for (const cu of patch.charUpdates) {
        const existing = characters.get(cu.name) || { name: cu.name, attrs: {}, lastSeenDay: clock.day };
        Object.assign(existing.attrs, cu.attrs);
        existing.lastSeenDay = clock.day;
        characters.set(cu.name, existing);
        if (!clock.present.includes(cu.name)) clock.present.push(cu.name);
        touched++;
      }

      // 3) Scenes
      for (const su of patch.sceneUpdates) {
        scenes.set(su.name, { name: su.name, detail: su.detail });
        touched++;
      }

      // 4) Items
      for (const it of patch.itemsAdd) {
        const prev = items.get(it.name) || { name: it.name, owner: '', tier: '普通', note: '', status: '持有' };
        items.set(it.name, {
          name: it.name,
          owner: it.owner || prev.owner,
          tier: it.tier === '关键' ? '关键' : prev.tier,
          note: it.note || prev.note,
          status: '持有',
        });
        touched++;
      }
      for (const rm of patch.itemsRemove) {
        const needle = rm.toLowerCase();
        for (const it of items.values()) {
          if (it.name.toLowerCase().includes(needle) || needle.includes(it.name.toLowerCase())) {
            it.status = '已消耗';
            touched++;
          }
        }
      }

      // 5) Episodes with Jaccard Auto-Deduplication & Consolidation (STARmem-inspired)
      patch.episodes.forEach((ep, eIdx) => {
        const id = `auto_ep_${i}_${swipeId}_${bIdx}_${eIdx}`;
        if (overrides.deletedIds?.[id]) return;
        const edited = overrides.editedEpisodes?.[id];
        const pinnedOverride = overrides.pinnedIds?.[id];
        const text = edited?.text ?? ep.text;
        const tags = edited?.tags ?? ep.tags;
        const isCore = typeof pinnedOverride === 'boolean' ? pinnedOverride : ep.isCore;

        // Check consolidation against existing non-manual episodes
        const dup = episodes.find((old) => jaccardSimilarity(old.text, text) >= 0.65);
        if (dup) {
          dup.text = text.length >= dup.text.length ? text : dup.text;
          dup.tags = Array.from(new Set([...(dup.tags || []), ...tags])).slice(0, 6);
          dup.isCore = dup.isCore || isCore;
          dup.mentions = (dup.mentions || 1) + 1;
          dup.floor = i + 1;
          touched++;
          return;
        }

        episodes.push({
          id,
          floor: i + 1,
          storyDay: clock.day,
          storyPeriod: clock.period,
          location: clock.location,
          entities: [...clock.present],
          isCore,
          tags,
          text,
          mentions: 1,
          source: 'auto',
        });
        touched++;
      });

      // 6) Promises
      patch.promisesAdd.forEach((text, pIdx) => {
        const id = `auto_pr_${i}_${swipeId}_${bIdx}_${pIdx}`;
        if (overrides.deletedIds?.[id]) return;
        const norm = text.replace(/\s+/g, '');
        if (!promises.some((p) => p.text.replace(/\s+/g, '') === norm)) {
          promises.push({ id, floor: i + 1, storyDay: clock.day, text, done: false, source: 'auto' });
          touched++;
        }
      });
      for (const doneKey of patch.promisesDone) {
        const needle = doneKey.replace(/\s+/g, '').toLowerCase();
        for (const p of promises) {
          if (p.done) continue;
          const hay = p.text.replace(/\s+/g, '').toLowerCase();
          if (hay.includes(needle) || needle.includes(hay) || jaccardSimilarity(needle, hay) >= 0.4) {
            p.done = true;
            touched++;
          }
        }
      }
    });

    if (touched > 0) perFloorSummary.set(i, { touched });
  }

  // Merge manual additions
  for (const me of overrides.manualEpisodes || []) {
    if (!overrides.deletedIds?.[me.id]) {
      episodes.push({
        storyDay: clock.day,
        storyPeriod: clock.period,
        entities: [],
        mentions: 1,
        ...me,
        source: 'manual',
      });
    }
  }
  for (const mp of overrides.manualPromises || []) {
    if (!overrides.deletedIds?.[mp.id]) promises.push({ ...mp, source: 'manual' });
  }
  for (const p of promises) {
    if (typeof overrides.resolvedOverrides?.[p.id] === 'boolean') {
      p.done = overrides.resolvedOverrides[p.id];
    }
  }

  // Build Typed Associative Graph over Episodes (MAGMA-lite)
  const graph = buildTypedGraph(episodes);

  const result = {
    clock,
    characters: Array.from(characters.values()),
    scenes: Array.from(scenes.values()),
    items: Array.from(items.values()),
    episodes,
    promises,
    graph,
    perFloorSummary,
    totalFloors: chat.length,
  };
  uiState.cachedMemory = result;
  return result;
}

/**
 * Typed Memory Graph: links episodes by shared entity/location, shared tag, and same story day
 */
function buildTypedGraph(episodes) {
  const adj = new Map();
  episodes.forEach((e) => adj.set(e.id, []));

  for (let i = 0; i < episodes.length; i++) {
    for (let j = i + 1; j < episodes.length; j++) {
      const a = episodes[i];
      const b = episodes[j];

      // 1. Shared topic tag (strongest associative bridge)
      const sharedTags = (a.tags || []).filter((t) => (b.tags || []).includes(t));
      if (sharedTags.length) {
        const edge = { type: 'same_topic', label: sharedTags[0], weight: 0.88 };
        adj.get(a.id).push({ to: b.id, ...edge });
        adj.get(b.id).push({ to: a.id, ...edge });
        continue;
      }

      // 2. Shared location (spatial bridge)
      if (a.location && b.location && a.location === b.location) {
        const edge = { type: 'same_place', label: a.location, weight: 0.78 };
        adj.get(a.id).push({ to: b.id, ...edge });
        adj.get(b.id).push({ to: a.id, ...edge });
        continue;
      }

      // 3. Same story day & close turns (temporal_next bridge)
      if (a.storyDay && b.storyDay && a.storyDay === b.storyDay && Math.abs((a.floor || 0) - (b.floor || 0)) <= 4) {
        const edge = { type: 'temporal_next', label: a.storyPeriod || `第${a.storyDay}天`, weight: 0.68 };
        adj.get(a.id).push({ to: b.id, ...edge });
        adj.get(b.id).push({ to: a.id, ...edge });
      }
    }
  }
  return adj;
}

// ---------------------------------------------------------------------------
// 6. Zero-API 2-Hop Typed Graph Recall Engine (BM25+ Seeds -> Beam Expansion)
// ---------------------------------------------------------------------------

function recallWithGraph(queryText, allEpisodes, candidateIds, graph, limit) {
  if (!queryText || !allEpisodes.length || limit <= 0) return { items: [], traces: [] };

  const qTokens = extractTokens(queryText);
  const qLower = queryText.toLowerCase();
  const N = allEpisodes.length;
  const df = new Map();

  const docTokens = new Map();
  for (const ep of allEpisodes) {
    const t = extractTokens(`${ep.text} ${(ep.tags || []).join(' ')} ${ep.location || ''}`);
    docTokens.set(ep.id, t);
    for (const bg of t.bigrams) df.set(bg, (df.get(bg) || 0) + 1);
    for (const w of t.words) df.set(w, (df.get(w) || 0) + 1);
  }

  // Stage 1: BM25+ Seed Scoring across all episodes
  const seedScores = new Map();
  const seedReasons = new Map();

  for (const ep of allEpisodes) {
    const dt = docTokens.get(ep.id);
    let score = 0;
    const hitLabels = [];

    for (const tag of ep.tags || []) {
      const tl = tag.toLowerCase();
      if (tl.length >= 2 && qLower.includes(tl)) {
        score += 6.5;
        hitLabels.push(tag);
      }
    }
    if (ep.location && ep.location.length >= 2 && qLower.includes(ep.location.toLowerCase())) {
      score += 4.5;
      hitLabels.push(ep.location);
    }
    for (const bg of qTokens.bigrams) {
      if (dt.bigrams.has(bg)) {
        const idf = Math.log(1 + (N + 1) / ((df.get(bg) || 1) + 0.5));
        score += 2.6 * idf;
        if (hitLabels.length < 2) hitLabels.push(bg);
      }
    }
    for (const w of qTokens.words) {
      if (dt.words.has(w)) {
        const idf = Math.log(1 + (N + 1) / ((df.get(w) || 1) + 0.5));
        score += 3.0 * idf;
        if (hitLabels.length < 2) hitLabels.push(w);
      }
    }

    if (score >= 2.2) {
      seedScores.set(ep.id, score);
      seedReasons.set(ep.id, {
        hop: 0,
        reason: hitLabels.length ? `直接命中「${hitLabels[0]}」` : '语义重合',
      });
    }
  }

  const topSeeds = Array.from(seedScores.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3);

  // Stage 2: 2-Hop Typed Graph Beam Expansion (beam width = 5)
  const finalScores = new Map(seedScores);
  const finalMeta = new Map(seedReasons);
  const epById = new Map(allEpisodes.map((e) => [e.id, e]));

  for (const [seedId, sScore] of topSeeds) {
    const seedEp = epById.get(seedId);
    const hop1Edges = (graph.get(seedId) || []).slice(0, 5);
    for (const e1 of hop1Edges) {
      const h1Score = sScore * e1.weight * 0.68;
      if (h1Score > (finalScores.get(e1.to) || 0)) {
        finalScores.set(e1.to, h1Score);
        finalMeta.set(e1.to, {
          hop: 1,
          reason: `顺藤摸瓜 · 由「${e1.label}」关联`,
        });
      }
      // 2nd hop
      const hop2Edges = (graph.get(e1.to) || []).slice(0, 3);
      for (const e2 of hop2Edges) {
        if (e2.to === seedId) continue;
        const h2Score = h1Score * e2.weight * 0.62;
        if (h2Score >= 1.8 && h2Score > (finalScores.get(e2.to) || 0)) {
          finalScores.set(e2.to, h2Score);
          finalMeta.set(e2.to, {
            hop: 2,
            reason: `深层联想 · 经「${e1.label}」→「${e2.label}」`,
          });
        }
      }
    }
  }

  // Stage 3: Composite Re-Ranking (Relevance × Maturity/Importance) restricted to archived candidates
  const ranked = [];
  for (const [id, rawScore] of finalScores.entries()) {
    if (!candidateIds.has(id)) continue;
    const ep = epById.get(id);
    if (!ep) continue;
    const maturityBoost = 1 + Math.min(0.4, ((ep.mentions || 1) - 1) * 0.15);
    const total = rawScore * maturityBoost;
    const meta = finalMeta.get(id) || { hop: 0, reason: '相关' };
    ranked.push({ ep, score: total, hop: meta.hop, reason: meta.reason });
  }

  ranked.sort((a, b) => b.score - a.score);
  const picked = ranked.slice(0, limit);
  return {
    items: picked.map((p) => p.ep),
    traces: picked.map((p) => ({
      id: p.ep.id,
      text: p.ep.text,
      hop: p.hop,
      reason: p.reason,
      score: Number(p.score.toFixed(2)),
    })),
  };
}

// ---------------------------------------------------------------------------
// 7. Memory Context Compiler, Macro & Generate Interceptor
// ---------------------------------------------------------------------------

function buildMemoryInjectionPayload(chatSlice, includeProtocol = true) {
  const settings = getSettings();
  const mem = rebuildMemoryState();

  const recentLimit = Math.max(0, Number(settings.recentLimit) || 5);
  const recallLimit = Math.max(0, Number(settings.recallLimit) || 4);

  const coreEps = mem.episodes.filter((e) => e.isCore);
  const normalEps = mem.episodes.filter((e) => !e.isCore);
  const recentEps = recentLimit > 0 ? normalEps.slice(-recentLimit) : [];
  const archivedEps = recentLimit > 0 ? normalEps.slice(0, Math.max(0, normalEps.length - recentLimit)) : normalEps;
  const archivedIds = new Set(archivedEps.map((e) => e.id));

  const recentChatText = (chatSlice || [])
    .slice(-3)
    .map((m) => stripMemTags(m?.mes || ''))
    .join('\n');

  const { items: recalledEps, traces } = recallWithGraph(
    recentChatText,
    mem.episodes,
    archivedIds,
    mem.graph,
    recallLimit
  );

  uiState.lastRecallMap = new Map(traces.map((t) => [t.id, t]));
  uiState.lastTraces = traces;

  const sections = [];

  // 1) Story Clock & Current Scene (with physical features)
  const clockBits = [];
  if (mem.clock.day) clockBits.push(`第${mem.clock.day}天`);
  if (mem.clock.period) clockBits.push(mem.clock.period);
  if (mem.clock.location) clockBits.push(`地点：${mem.clock.location}`);
  if (mem.clock.present.length) clockBits.push(`在场：${mem.clock.present.join('、')}`);
  if (clockBits.length) {
    let sceneLine = clockBits.join(' | ');
    const curScene = mem.scenes.find((sc) => sc.name === mem.clock.location);
    if (curScene) sceneLine += `\n环境特征：${curScene.detail}`;
    sections.push(`【当前时空】\n${sceneLine}`);
  }

  // 2) Present Characters ONLY (Costume Lock + Mood + Relation — saves tokens!)
  const activeChars = mem.characters.filter(
    (c) => mem.clock.present.includes(c.name) || recentChatText.includes(c.name)
  );
  if (activeChars.length) {
    const charLines = activeChars.map((c) => {
      const attrStr = Object.entries(c.attrs)
        .map(([k, v]) => `${k}=${v}`)
        .join(' | ');
      return `- ${c.name}：${attrStr}`;
    });
    sections.push(`【在场人物状态（防穿帮）】\n${charLines.join('\n')}`);
  }

  // 3) Active Key Items
  const activeItems = mem.items.filter((it) => it.status === '持有');
  if (activeItems.length) {
    const itemLines = activeItems.map(
      (it) => `- ${it.name}${it.owner ? `(${it.owner})` : ''}${it.note ? `：${it.note}` : ''}`
    );
    sections.push(`【随身与关键物品】\n${itemLines.join('\n')}`);
  }

  // 4) Open Promises
  const openPromises = mem.promises.filter((p) => !p.done);
  if (openPromises.length) {
    sections.push(`【未完的约定与伏笔】\n${openPromises.map((p) => `- ${p.text}`).join('\n')}`);
  }

  // Helper for relative time formatting
  const fmtEp = (e) => {
    const rel = formatRelativeTime(e.storyDay, mem.clock.day, e.storyPeriod);
    const prefix = rel ? `[${rel}] ` : '';
    const tags = e.tags?.length ? `(${e.tags.join(',')}) ` : '';
    return `- ${prefix}${tags}${e.text}`;
  };

  if (coreEps.length) {
    sections.push(`【重要记忆（永久保留）】\n${coreEps.map(fmtEp).join('\n')}`);
  }
  if (recentEps.length) {
    sections.push(`【近期经历】\n${recentEps.map(fmtEp).join('\n')}`);
  }
  if (recalledEps.length) {
    sections.push(
      `【此刻联想到的旧事（关联图谱召回）】\n${recalledEps
        .map((e) => {
          const tr = uiState.lastRecallMap.get(e.id);
          return `${fmtEp(e)}${tr?.hop > 0 ? ` ← ${tr.reason}` : ''}`;
        })
        .join('\n')}`
    );
  }

  const memoryBlock = sections.length
    ? `<memory_notebook>\n以下是已发生的真实记忆与当前时空状态，请自然融入言行与描写，保持时间线、衣装与物品一致，不要生硬背诵。\n\n${sections.join('\n\n')}\n</memory_notebook>`
    : '';

  if (!includeProtocol) return memoryBlock;

  const protocolPrompt =
    (settings.customPrompt && settings.customPrompt.trim()) ||
    DEFAULT_PROMPTS[settings.preset] ||
    DEFAULT_PROMPTS.companion;

  return memoryBlock ? `${memoryBlock}\n\n${protocolPrompt}` : protocolPrompt;
}

globalThis.stMemoryNotebookInterceptor = async function (chat, contextSize, abort, type) {
  try {
    const settings = getSettings();
    if (!settings.enabled || type === 'quiet') return;
    if (!Array.isArray(chat) || chat.length === 0) return;

    // Strip old <mem_note> from history copies
    for (let i = 0; i < chat.length; i++) {
      if (chat[i]?.mes && /<(?:mem_note|mem)>/i.test(chat[i].mes)) {
        chat[i] = structuredClone(chat[i]);
        chat[i].mes = stripMemTags(chat[i].mes);
      }
    }

    // In macro mode, user places {{memory_diary}} manually; we only refresh recall cache
    const payload = buildMemoryInjectionPayload(chat, true);
    if (settings.injectMode === 'auto') {
      const systemInjection = {
        is_user: false,
        is_system: true,
        name: 'Memory Diary Pro',
        send_date: Date.now(),
        mes: payload,
      };
      const depth = Math.max(0, Math.min(chat.length, Number(settings.injectDepth) || 1));
      chat.splice(Math.max(0, chat.length - depth), 0, systemInjection);
    }

    if (uiState.isOpen) renderDrawerBody();
  } catch (err) {
    console.error(`[${MODULE_NAME}] interceptor error:`, err);
  }
};

function registerMemoryMacro() {
  const ctx = getContextSafe();
  const handler = () => {
    const s = getSettings();
    if (!s.enabled) return '';
    return buildMemoryInjectionPayload(ctx?.chat || [], true);
  };
  if (ctx?.macros?.register) {
    ctx.macros.register('memory_diary', {
      description: '插入记忆小本 Pro 的完整记忆上下文与单次生成协议',
      handler,
    });
  } else if (ctx?.registerMacro) {
    ctx.registerMacro('memory_diary', handler);
  }
}

// ---------------------------------------------------------------------------
// 8. Message Display Hiding & Subtle Footnote
// ---------------------------------------------------------------------------

function registerMessageFormatterHook() {
  const mf = getContextSafe()?.messageFormatter;
  if (mf?.addHook) {
    mf.addHook(
      (mes, hookCtx) => {
        if (hookCtx?.isUser || !mes || !/<(?:mem_note|mem)/i.test(mes)) return mes;
        return stripMemTags(mes);
      },
      {
        stage: mf.stage?.BEFORE_REGEX ?? 'beforeRegex',
        order: mf.hook_order?.EARLY ?? 10,
      }
    );
  }
}

function attachMessageStamp(messageId) {
  const settings = getSettings();
  if (!settings.showMessageStamp) return;
  const mem = uiState.cachedMemory || rebuildMemoryState();
  const summary = mem.perFloorSummary.get(Number(messageId));

  const mesEl = document.querySelector(`.mes[mesid="${messageId}"] .mes_text`);
  if (!mesEl) return;

  mesEl.querySelectorAll('.mn-msg-stamp-line').forEach((n) => n.remove());

  if (mesEl.innerHTML.includes('&lt;mem_note&gt;') || mesEl.innerHTML.includes('<mem_note>')) {
    mesEl.innerHTML = mesEl.innerHTML
      .replace(/&lt;(?:mem_note|mem)&gt;[\s\S]*?(?:&lt;\/(?:mem_note|mem)&gt;|$)/gi, '')
      .replace(/<(?:mem_note|mem)>[\s\S]*?(?:<\/(?:mem_note|mem)>|$)/gi, '');
  }

  if (!summary) return;
  const wrap = document.createElement('span');
  wrap.className = 'mn-msg-stamp-line';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'mn-msg-stamp';
  btn.innerHTML = `${DOODLES.feather}<span>已记进小本本</span>`;
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    openDrawer('episodes');
  });
  wrap.appendChild(btn);
  mesEl.appendChild(wrap);
}

// ---------------------------------------------------------------------------
// 9. Illustrated Pocket Stationery UI
// ---------------------------------------------------------------------------

function showToast(msg) {
  let el = document.getElementById('mn-toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'mn-toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.remove('show'), 2000);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getCurrentCharName() {
  const ctx = getContextSafe();
  if (!ctx) return '小本本';
  if (ctx.groupId) return '群聊';
  return ctx.characters?.[ctx.characterId]?.name || '小本本';
}

function mountUI() {
  if (document.getElementById('mn-fab')) return;

  const fab = document.createElement('button');
  fab.id = 'mn-fab';
  fab.type = 'button';
  fab.setAttribute('aria-label', '打开记忆小本 Pro');
  fab.style.cssText = 'position:fixed!important;right:0!important;bottom:140px!important;z-index:2147483000!important;display:inline-flex!important;align-items:center!important;gap:8px!important;padding:10px 14px 10px 12px!important;background:#fffdf9!important;color:#3b2e26!important;border:1.5px solid rgba(227,154,135,0.65)!important;border-right:none!important;border-radius:22px 0 0 22px!important;box-shadow:-4px 8px 24px rgba(68,48,36,0.18)!important;font-size:13px!important;font-weight:600!important;opacity:1!important;visibility:visible!important;pointer-events:auto!important;';
  fab.innerHTML = `
    <span class="mn-fab-dot"></span>
    <span class="mn-fab-charm">${DOODLES.bow}</span>
    <span>小本本</span>
  `;
  fab.addEventListener('click', () => openDrawer());
  document.body.appendChild(fab);

  const backdrop = document.createElement('div');
  backdrop.id = 'mn-backdrop';
  backdrop.addEventListener('click', closeDrawer);
  document.body.appendChild(backdrop);

  const drawer = document.createElement('aside');
  drawer.id = 'mn-drawer';
  drawer.innerHTML = `
    <div class="mn-washi-top"></div>
    <div class="mn-header">
      <div class="mn-brand">
        <div class="mn-avatar-stamp">${DOODLES.tulip}</div>
        <div class="mn-title-wrap">
          <h2 class="mn-title" id="mn-title">小本本</h2>
          <p class="mn-subtitle" id="mn-subtitle"></p>
        </div>
      </div>
      <div class="mn-head-tools">
        <button type="button" class="mn-round-btn" id="mn-settings-btn" title="设置与联想追踪">${DOODLES.sliders}</button>
        <button type="button" class="mn-round-btn" id="mn-close-btn" title="收起">${DOODLES.close}</button>
      </div>
    </div>
    <div class="mn-tabs" id="mn-tabs">
      <button type="button" class="mn-tab active" data-tab="now"><span class="mn-tab-dot peach"></span>此刻</button>
      <button type="button" class="mn-tab" data-tab="episodes"><span class="mn-tab-dot butter"></span>记忆</button>
      <button type="button" class="mn-tab" data-tab="promises"><span class="mn-tab-dot sage"></span>约定</button>
    </div>
    <div class="mn-body" id="mn-body"></div>
  `;
  document.body.appendChild(drawer);

  drawer.querySelector('#mn-close-btn')?.addEventListener('click', closeDrawer);
  drawer.querySelector('#mn-settings-btn')?.addEventListener('click', () => {
    uiState.inSettings = !uiState.inSettings;
    uiState.addingKind = null;
    uiState.editingId = null;
    renderDrawer();
  });

  drawer.querySelectorAll('.mn-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      uiState.inSettings = false;
      uiState.activeTab = btn.dataset.tab;
      uiState.addingKind = null;
      uiState.editingId = null;
      renderDrawer();
    });
  });

  updateFabDot();
}

function openDrawer(tab) {
  if (tab) {
    uiState.activeTab = tab;
    uiState.inSettings = false;
  }
  uiState.isOpen = true;
  uiState.hasUnread = false;
  rebuildMemoryState();
  document.getElementById('mn-backdrop')?.classList.add('open');
  document.getElementById('mn-drawer')?.classList.add('open');
  updateFabDot();
  renderDrawer();
}

function closeDrawer() {
  uiState.isOpen = false;
  uiState.addingKind = null;
  uiState.editingId = null;
  document.getElementById('mn-backdrop')?.classList.remove('open');
  document.getElementById('mn-drawer')?.classList.remove('open');
}

function updateFabDot() {
  document.getElementById('mn-fab')?.classList.toggle('has-unread', uiState.hasUnread);
}

function renderDrawerHeader() {
  const s = getSettings();
  const mem = uiState.cachedMemory || rebuildMemoryState();
  const name = getCurrentCharName();
  const titleEl = document.getElementById('mn-title');
  const subEl = document.getElementById('mn-subtitle');
  if (titleEl) titleEl.textContent = name === '小本本' ? '我们的小本本' : `${name} 的小本本`;
  if (subEl) {
    const openPr = mem.promises.filter((p) => !p.done).length;
    subEl.textContent = s.enabled
      ? `第 ${mem.clock.day} 天 · ${mem.episodes.length} 段记忆 · ${openPr} 个约定`
      : '记忆已暂停';
  }
  document.getElementById('mn-settings-btn')?.classList.toggle('active', uiState.inSettings);
}

function renderDrawer() {
  renderDrawerHeader();
  document.querySelectorAll('#mn-tabs .mn-tab').forEach((btn) => {
    btn.classList.toggle('active', !uiState.inSettings && btn.dataset.tab === uiState.activeTab);
  });
  renderDrawerBody();
  updateFabDot();
}

function renderDrawerBody() {
  const body = document.getElementById('mn-body');
  if (!body) return;
  const mem = uiState.cachedMemory || rebuildMemoryState();

  if (uiState.inSettings) renderSettingsView(body, mem);
  else if (uiState.activeTab === 'now') renderNowTab(body, mem);
  else if (uiState.activeTab === 'episodes') renderEpisodesTab(body, mem);
  else renderPromisesTab(body, mem);
}

// --- Tab 1: 此刻（故事时钟 + 场景特征 + 在场人物衣装心情 + 关键物品） ---
function renderNowTab(container, mem) {
  const { clock, characters, scenes, items } = mem;
  const curScene = scenes.find((sc) => sc.name === clock.location);
  const headline = [clock.period, clock.location].filter(Boolean).join(' · ') || '此时此刻';

  let html = `
    <div class="mn-postcard">
      <div class="mn-tape"></div>
      <div class="mn-clock-head">
        <div class="mn-clock-main">${DOODLES.moon}<span>${escapeHtml(headline)}</span></div>
        <span class="mn-day-chip">第 ${clock.day} 天</span>
      </div>
      ${
        curScene
          ? `<div class="mn-scene-desc">${escapeHtml(curScene.detail)}</div>`
          : `<div class="mn-scene-desc">场景细节会在到达新地点时自动记下，下次重访不穿帮。</div>`
      }
      <div class="mn-card-foot" style="margin-top:6px;">
        <span>在场：${clock.present.length ? escapeHtml(clock.present.join('、')) : '等待记录'}</span>
      </div>
    </div>
  `;

  if (characters.length) {
    const presentChars = characters.filter((c) => clock.present.includes(c.name));
    const awayChars = characters.filter((c) => !clock.present.includes(c.name));
    html += `<div class="mn-sub-label"><span>人物与衣装</span><span style="font-weight:400;color:var(--md-ink-faint);">仅在场人物会占用上下文</span></div>`;
    for (const c of [...presentChars, ...awayChars]) {
      const isHere = clock.present.includes(c.name);
      html += `
        <div class="mn-char-card ${isHere ? '' : 'absent'}">
          <div class="mn-char-top">
            <span class="mn-char-name">${escapeHtml(c.name)}</span>
            <span class="${isHere ? 'mn-here-badge' : 'mn-away-badge'}">${isHere ? '在场' : '不在场 · 已省Token'}</span>
          </div>
          <div class="mn-char-attrs">
            ${Object.entries(c.attrs)
              .map(([k, v]) => `<div><span class="mn-attr-k">${escapeHtml(k)}</span>${escapeHtml(v)}</div>`)
              .join('')}
          </div>
        </div>
      `;
    }
  }

  if (items.length) {
    html += `<div class="mn-sub-label"><span>随身与关键物品</span></div><div class="mn-item-grid">`;
    for (const it of items) {
      const cls = `mn-item-pill ${it.tier === '关键' ? 'critical' : ''} ${it.status === '已消耗' ? 'consumed' : ''}`;
      html += `
        <div class="${cls}" title="${escapeHtml(it.note || '')}">
          <span>${escapeHtml(it.name)}</span>
          ${it.owner ? `<span class="mn-item-owner">· ${escapeHtml(it.owner)}</span>` : ''}
        </div>
      `;
    }
    html += `</div>`;
  }

  container.innerHTML = html;
}

// --- Tab 2: 记忆（带故事相对时间 + 两跳联想理由） ---
function renderEpisodesTab(container, mem) {
  let list = [...mem.episodes].reverse();
  if (uiState.epFilter === 'core') list = list.filter((e) => e.isCore);
  if (uiState.searchQuery.trim()) {
    const q = uiState.searchQuery.trim().toLowerCase();
    list = list.filter(
      (e) =>
        e.text.toLowerCase().includes(q) ||
        (e.tags || []).some((t) => t.toLowerCase().includes(q))
    );
  }

  let html = `
    <div class="mn-bar-soft">
      <div class="mn-search-pill">
        ${DOODLES.search}
        <input id="mn-ep-search" placeholder="翻找旧回忆…" value="${escapeHtml(uiState.searchQuery)}" />
      </div>
      <button type="button" class="mn-pill-action" id="mn-add-ep-btn">${DOODLES.plus}<span>记一笔</span></button>
    </div>
    <div class="mn-filter-strip">
      <button type="button" class="mn-filter-link ${uiState.epFilter === 'all' ? 'active' : ''}" data-filter="all">全部 (${mem.episodes.length})</button>
      <button type="button" class="mn-filter-link ${uiState.epFilter === 'core' ? 'active' : ''}" data-filter="core">珍藏星标 (${mem.episodes.filter((e) => e.isCore).length})</button>
    </div>
  `;

  if (uiState.addingKind === 'episode') {
    html += `
      <div class="mn-write-box">
        <textarea class="mn-ta" id="mn-new-ep-text" placeholder="写下不想让 TA 忘记的小事…"></textarea>
        <input class="mn-in" id="mn-new-ep-tags" placeholder="小标签（可选，逗号隔开，方便联想召回）" />
        <div class="mn-write-foot">
          <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;color:var(--md-ink-soft);cursor:pointer;">
            <input type="checkbox" id="mn-new-ep-core" />
            <span>做成珍藏票根（永远记住）</span>
          </label>
          <div style="display:flex;gap:6px;">
            <button type="button" class="mn-btn-cancel" id="mn-cancel-inline">取消</button>
            <button type="button" class="mn-btn-main" id="mn-save-ep-btn">夹进去</button>
          </div>
        </div>
      </div>
    `;
  }

  if (!list.length) {
    html += `
      <div class="mn-empty">
        <div class="mn-empty-doodle">${DOODLES.tulip}</div>
        <div class="mn-empty-t">${mem.episodes.length ? '没翻到这段回忆' : '这一页还空着'}</div>
        <div class="mn-empty-p">${mem.episodes.length ? '换个词试试看。' : '正常聊天就好，重要的小事会自动按时间线和关联网络收进来。'}</div>
      </div>
    `;
  } else {
    html += `<div class="mn-stream">`;
    for (const ep of list) {
      const recallInfo = uiState.lastRecallMap.get(ep.id);
      const relTime = formatRelativeTime(ep.storyDay, mem.clock.day, ep.storyPeriod);
      if (uiState.editingId === ep.id) {
        html += `
          <div class="mn-write-box">
            <textarea class="mn-ta" id="mn-edit-ep-text">${escapeHtml(ep.text)}</textarea>
            <input class="mn-in" id="mn-edit-ep-tags" value="${escapeHtml((ep.tags || []).join(', '))}" placeholder="小标签（逗号隔开）" />
            <div class="mn-write-foot">
              <span></span>
              <div style="display:flex;gap:6px;">
                <button type="button" class="mn-btn-cancel" id="mn-cancel-inline">取消</button>
                <button type="button" class="mn-btn-main" data-save-ep-id="${escapeHtml(ep.id)}">保存</button>
              </div>
            </div>
          </div>
        `;
      } else {
        const cls = ep.isCore ? 'mn-ticket' : `mn-diary-note ${recallInfo ? 'recalled' : ''}`;
        html += `
          <div class="${cls}">
            <div class="mn-note-head">
              <div class="mn-note-meta">
                <span class="mn-rel-time">${escapeHtml(relTime || (ep.floor ? `第 ${ep.floor} 楼` : '手写'))}</span>
                ${ep.isCore ? '<span style="color:#b88424;font-weight:600;">珍藏</span>' : ''}
                ${
                  recallInfo
                    ? `<span class="${recallInfo.hop > 0 ? 'mn-hop-chip' : 'mn-recalled-chip'}">${escapeHtml(recallInfo.reason)}</span>`
                    : ''
                }
              </div>
              <div class="mn-hover-ops">
                <button type="button" class="mn-tiny-op ${ep.isCore ? 'star-on' : ''}" data-pin-ep="${escapeHtml(ep.id)}" title="${ep.isCore ? '取消珍藏' : '标为珍藏'}">
                  ${ep.isCore ? DOODLES.starFill : DOODLES.star}
                </button>
                <button type="button" class="mn-tiny-op" data-edit-ep="${escapeHtml(ep.id)}" title="修改">${DOODLES.edit}</button>
                <button type="button" class="mn-tiny-op del" data-del-ep="${escapeHtml(ep.id)}" title="撕掉">${DOODLES.trash}</button>
              </div>
            </div>
            <div class="mn-note-body">${escapeHtml(ep.text)}</div>
            ${
              ep.tags?.length
                ? `<div class="mn-note-tags">${ep.tags.map((t) => `<span class="mn-tag-soft"># ${escapeHtml(t)}</span>`).join('')}</div>`
                : ''
            }
          </div>
        `;
      }
    }
    html += `</div>`;
  }

  container.innerHTML = html;

  container.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      uiState.epFilter = btn.dataset.filter;
      renderDrawerBody();
    });
  });
  const searchInput = container.querySelector('#mn-ep-search');
  searchInput?.addEventListener('input', (e) => {
    uiState.searchQuery = e.target.value;
    renderDrawerBody();
    const restored = document.getElementById('mn-ep-search');
    if (restored) {
      restored.focus();
      restored.setSelectionRange(restored.value.length, restored.value.length);
    }
  });
  container.querySelector('#mn-add-ep-btn')?.addEventListener('click', () => {
    uiState.addingKind = uiState.addingKind === 'episode' ? null : 'episode';
    uiState.editingId = null;
    renderDrawerBody();
  });
  container.querySelector('#mn-cancel-inline')?.addEventListener('click', () => {
    uiState.addingKind = null;
    uiState.editingId = null;
    renderDrawerBody();
  });
  container.querySelector('#mn-save-ep-btn')?.addEventListener('click', async () => {
    const text = container.querySelector('#mn-new-ep-text')?.value.trim();
    if (!text) return showToast('先写点内容哦');
    const rawTags = container.querySelector('#mn-new-ep-tags')?.value || '';
    const tags = rawTags.split(/[,，、]+/).map((t) => t.trim()).filter(Boolean).slice(0, 6);
    const isCore = !!container.querySelector('#mn-new-ep-core')?.checked;
    getManualOverrides().manualEpisodes.push({
      id: `manual_ep_${Date.now()}`,
      floor: null,
      storyDay: mem.clock.day,
      storyPeriod: mem.clock.period,
      isCore,
      tags,
      text,
    });
    await persistOverrides();
    uiState.addingKind = null;
    rebuildMemoryState();
    renderDrawer();
    showToast('夹进小本本啦');
  });
  container.querySelectorAll('[data-pin-ep]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.pinEp;
      const target = mem.episodes.find((e) => e.id === id);
      if (!target) return;
      const ov = getManualOverrides();
      const nextVal = !target.isCore;
      if (target.source === 'manual') {
        const m = ov.manualEpisodes.find((e) => e.id === id);
        if (m) m.isCore = nextVal;
      } else {
        ov.pinnedIds[id] = nextVal;
      }
      await persistOverrides();
      rebuildMemoryState();
      renderDrawer();
      showToast(nextVal ? '已做成珍藏票根' : '已取消珍藏');
    });
  });
  container.querySelectorAll('[data-edit-ep]').forEach((btn) => {
    btn.addEventListener('click', () => {
      uiState.editingId = btn.dataset.editEp;
      uiState.addingKind = null;
      renderDrawerBody();
    });
  });
  container.querySelector('[data-save-ep-id]')?.addEventListener('click', async (e) => {
    const id = e.currentTarget.dataset.saveEpId;
    const text = container.querySelector('#mn-edit-ep-text')?.value.trim();
    if (!text) return showToast('不能为空哦');
    const rawTags = container.querySelector('#mn-edit-ep-tags')?.value || '';
    const tags = rawTags.split(/[,，、]+/).map((t) => t.trim()).filter(Boolean).slice(0, 6);
    const ov = getManualOverrides();
    const manualItem = ov.manualEpisodes.find((x) => x.id === id);
    if (manualItem) {
      manualItem.text = text;
      manualItem.tags = tags;
    } else {
      ov.editedEpisodes[id] = { text, tags };
    }
    await persistOverrides();
    uiState.editingId = null;
    rebuildMemoryState();
    renderDrawer();
    showToast('改好啦');
  });
  container.querySelectorAll('[data-del-ep]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.delEp;
      const ov = getManualOverrides();
      ov.deletedIds[id] = true;
      ov.manualEpisodes = ov.manualEpisodes.filter((x) => x.id !== id);
      await persistOverrides();
      rebuildMemoryState();
      renderDrawer();
      showToast('已撕掉这一条');
    });
  });
}

// --- Tab 3: 约定 ---
function renderPromisesTab(container, mem) {
  const openList = mem.promises.filter((p) => !p.done);
  const doneList = mem.promises.filter((p) => p.done);

  let html = '';
  if (uiState.addingKind === 'promise') {
    html += `
      <div class="mn-write-box">
        <input class="mn-in" id="mn-new-pr-text" placeholder="写下答应的事或还没解开的伏笔…" />
        <div class="mn-write-foot">
          <span></span>
          <div style="display:flex;gap:6px;">
            <button type="button" class="mn-btn-cancel" id="mn-cancel-inline">取消</button>
            <button type="button" class="mn-btn-main" id="mn-save-pr-btn">写上</button>
          </div>
        </div>
      </div>
    `;
  }

  if (!mem.promises.length) {
    html += `
      <div class="mn-empty">
        <div class="mn-empty-doodle">${DOODLES.bow}</div>
        <div class="mn-empty-t">还没有小约定</div>
        <div class="mn-empty-p">聊到想去的地方、答应的礼物或伏笔，会自动贴在这里。</div>
        <div style="margin-top:14px;">
          <button type="button" class="mn-pill-action" id="mn-add-pr-btn">${DOODLES.plus}<span>写一个约定</span></button>
        </div>
      </div>
    `;
  } else {
    html += `<div class="mn-sticky"><div class="mn-tape sage"></div>`;
    for (const p of [...openList, ...doneList]) {
      html += `
        <div class="mn-wish-row ${p.done ? 'done' : ''}">
          <button type="button" class="mn-wish-check" data-toggle-pr="${escapeHtml(p.id)}">
            ${p.done ? DOODLES.check : ''}
          </button>
          <div class="mn-wish-text">${escapeHtml(p.text)}</div>
          <div class="mn-hover-ops">
            <button type="button" class="mn-tiny-op del" data-del-pr="${escapeHtml(p.id)}" title="删掉">${DOODLES.trash}</button>
          </div>
        </div>
      `;
    }
    html += `
        <div class="mn-card-foot">
          <span>点小圆圈可以划掉</span>
          <button type="button" class="mn-pill-action" id="mn-add-pr-btn">${DOODLES.plus}<span>再记一个</span></button>
        </div>
      </div>
    `;
  }

  container.innerHTML = html;

  container.querySelector('#mn-add-pr-btn')?.addEventListener('click', () => {
    uiState.addingKind = uiState.addingKind === 'promise' ? null : 'promise';
    renderDrawerBody();
  });
  container.querySelector('#mn-cancel-inline')?.addEventListener('click', () => {
    uiState.addingKind = null;
    renderDrawerBody();
  });
  container.querySelector('#mn-save-pr-btn')?.addEventListener('click', async () => {
    const text = container.querySelector('#mn-new-pr-text')?.value.trim();
    if (!text) return showToast('先写下约定哦');
    getManualOverrides().manualPromises.push({
      id: `manual_pr_${Date.now()}`,
      floor: null,
      storyDay: mem.clock.day,
      text,
      done: false,
    });
    await persistOverrides();
    uiState.addingKind = null;
    rebuildMemoryState();
    renderDrawer();
    showToast('写进约定啦');
  });
  container.querySelectorAll('[data-toggle-pr]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.togglePr;
      const target = mem.promises.find((p) => p.id === id);
      if (!target) return;
      getManualOverrides().resolvedOverrides[id] = !target.done;
      await persistOverrides();
      rebuildMemoryState();
      renderDrawer();
    });
  });
  container.querySelectorAll('[data-del-pr]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.delPr;
      const ov = getManualOverrides();
      ov.deletedIds[id] = true;
      ov.manualPromises = ov.manualPromises.filter((x) => x.id !== id);
      await persistOverrides();
      rebuildMemoryState();
      renderDrawer();
      showToast('已删掉');
    });
  });
}

// --- Settings & Trace View ---
function renderSettingsView(container, mem) {
  const s = getSettings();
  const activePrompt = s.customPrompt?.trim() || DEFAULT_PROMPTS[s.preset] || DEFAULT_PROMPTS.companion;
  const ctx = getContextSafe();
  const previewText = uiState.showPromptPreview ? buildMemoryInjectionPayload(ctx?.chat || [], true) : '';

  container.innerHTML = `
    <div class="mn-pref-card">
      <div class="mn-opt-row" style="padding-top:0;">
        <span>开启小本本记忆</span>
        <button type="button" class="mn-pill-action" id="mn-toggle-enable">${s.enabled ? '开启中' : '已暂停'}</button>
      </div>
      <div class="mn-opt-row">
        <span>注入方式</span>
        <button type="button" class="mn-btn-cancel" id="mn-mode-toggle">${s.injectMode === 'auto' ? '自动紧贴最新对话' : '手动宏 {{memory_diary}}'}</button>
      </div>
      <div class="mn-opt-row">
        <span>消息下方显示小标记</span>
        <button type="button" class="mn-btn-cancel" id="mn-stamp-toggle">${s.showMessageStamp ? '显示' : '隐藏'}</button>
      </div>
    </div>

    <div class="mn-pref-card">
      <div class="mn-pref-h">记录风格</div>
      <div class="mn-mode-grid">
        <button type="button" class="mn-mode-btn ${s.preset === 'companion' ? 'active' : ''}" data-preset="companion">
          <div class="mn-mode-name">日常陪伴</div>
          <div class="mn-mode-sub">侧重情绪、衣装、称呼与小约定</div>
        </button>
        <button type="button" class="mn-mode-btn ${s.preset === 'story' ? 'active' : ''}" data-preset="story">
          <div class="mn-mode-name">剧情故事</div>
          <div class="mn-mode-sub">侧重时间、场景、道具与伏笔</div>
        </button>
      </div>
    </div>

    <div class="mn-pref-card">
      <div class="mn-pref-h">记忆召回份量</div>
      <div class="mn-opt-row">
        <span>固定带上的近期经历</span>
        <div class="mn-counter">
          <button type="button" data-step="recentLimit" data-delta="-1">−</button>
          <span>${s.recentLimit}</span>
          <button type="button" data-step="recentLimit" data-delta="1">+</button>
        </div>
      </div>
      <div class="mn-opt-row">
        <span>两跳图谱联想的旧事</span>
        <div class="mn-counter">
          <button type="button" data-step="recallLimit" data-delta="-1">−</button>
          <span>${s.recallLimit}</span>
          <button type="button" data-step="recallLimit" data-delta="1">+</button>
        </div>
      </div>
    </div>

    <div class="mn-pref-card">
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button type="button" class="mn-pill-action" id="mn-toggle-trace">${uiState.showTrace ? '收起联想追踪' : '本轮联想追踪'}</button>
        <button type="button" class="mn-btn-cancel" id="mn-toggle-preview">${uiState.showPromptPreview ? '收起注入预览' : '预览完整注入'}</button>
        <button type="button" class="mn-btn-cancel" id="mn-toggle-prompt">${uiState.showPromptEditor ? '收起提示词' : '改提示词'}</button>
        <button type="button" class="mn-btn-cancel" id="mn-export-md">导出文字</button>
      </div>
      ${
        uiState.showTrace
          ? `<div style="margin-top:10px;">${
              uiState.lastTraces.length
                ? uiState.lastTraces
                    .map(
                      (t) =>
                        `<div class="mn-trace-item"><strong>${escapeHtml(t.reason)}</strong>（分值 ${t.score}）<br/>${escapeHtml(t.text)}</div>`
                    )
                    .join('')
                : '<div class="mn-preview-paper">本轮还没有触发归档旧事的图谱联想（先发一句带旧事关键词的消息试试）。</div>'
            }</div>`
          : ''
      }
      ${uiState.showPromptPreview ? `<div class="mn-preview-paper">${escapeHtml(previewText)}</div>` : ''}
      ${
        uiState.showPromptEditor
          ? `
        <div style="margin-top:10px;">
          <textarea class="mn-ta" id="mn-custom-prompt" style="min-height:130px;">${escapeHtml(activePrompt)}</textarea>
          <div class="mn-write-foot" style="margin-top:8px;">
            <button type="button" class="mn-btn-cancel" id="mn-reset-prompt">恢复默认</button>
            <button type="button" class="mn-btn-main" id="mn-save-prompt">保存</button>
          </div>
        </div>
      `
          : ''
      }
    </div>
  `;

  container.querySelector('#mn-toggle-enable')?.addEventListener('click', () => {
    s.enabled = !s.enabled;
    saveSettings();
    renderDrawer();
    showToast(s.enabled ? '小本本已开启' : '已暂停记录');
  });
  container.querySelector('#mn-mode-toggle')?.addEventListener('click', () => {
    s.injectMode = s.injectMode === 'auto' ? 'macro' : 'auto';
    saveSettings();
    renderDrawerBody();
    showToast(s.injectMode === 'auto' ? '已切回自动注入' : '请在预设中放入 {{memory_diary}}');
  });
  container.querySelector('#mn-stamp-toggle')?.addEventListener('click', () => {
    s.showMessageStamp = !s.showMessageStamp;
    saveSettings();
    renderDrawerBody();
  });
  container.querySelectorAll('[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      s.preset = btn.dataset.preset;
      s.customPrompt = '';
      saveSettings();
      renderDrawerBody();
      showToast(s.preset === 'companion' ? '已切到日常陪伴' : '已切到剧情故事');
    });
  });
  container.querySelectorAll('[data-step]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.step;
      const delta = Number(btn.dataset.delta);
      const max = key === 'recentLimit' ? 15 : 10;
      s[key] = Math.max(0, Math.min(max, (Number(s[key]) || 0) + delta));
      saveSettings();
      renderDrawerBody();
    });
  });
  container.querySelector('#mn-toggle-trace')?.addEventListener('click', () => {
    uiState.showTrace = !uiState.showTrace;
    renderDrawerBody();
  });
  container.querySelector('#mn-toggle-preview')?.addEventListener('click', () => {
    uiState.showPromptPreview = !uiState.showPromptPreview;
    renderDrawerBody();
  });
  container.querySelector('#mn-toggle-prompt')?.addEventListener('click', () => {
    uiState.showPromptEditor = !uiState.showPromptEditor;
    renderDrawerBody();
  });
  container.querySelector('#mn-export-md')?.addEventListener('click', () => {
    const md = buildMarkdownExport(mem);
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${getCurrentCharName()}_记忆小本Pro.md`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('已经导出啦');
  });
  container.querySelector('#mn-save-prompt')?.addEventListener('click', () => {
    s.customPrompt = container.querySelector('#mn-custom-prompt')?.value.trim() || '';
    saveSettings();
    showToast('提示词已保存');
  });
  container.querySelector('#mn-reset-prompt')?.addEventListener('click', () => {
    s.customPrompt = '';
    saveSettings();
    renderDrawerBody();
    showToast('已恢复默认');
  });
}

function buildMarkdownExport(mem) {
  const lines = [`# ${getCurrentCharName()} 的记忆小本 Pro`, ''];
  lines.push(`## 当前时空（第 ${mem.clock.day} 天）`);
  if (mem.clock.period || mem.clock.location) {
    lines.push(`- ${[mem.clock.period, mem.clock.location].filter(Boolean).join(' · ')}`);
  }
  if (mem.characters.length) {
    lines.push('', '## 人物档案');
    mem.characters.forEach((c) => {
      const attrs = Object.entries(c.attrs).map(([k, v]) => `${k}=${v}`).join(' | ');
      lines.push(`- **${c.name}**：${attrs}`);
    });
  }
  if (mem.items.length) {
    lines.push('', '## 物品');
    mem.items.forEach((it) => lines.push(`- ${it.name}（${it.status}）${it.note ? `：${it.note}` : ''}`));
  }
  if (mem.promises.length) {
    lines.push('', '## 约定与伏笔');
    mem.promises.forEach((p) => lines.push(`- [${p.done ? 'x' : ' '}] ${p.text}`));
  }
  if (mem.episodes.length) {
    lines.push('', '## 记忆时间轴');
    mem.episodes.forEach((e) => {
      const rel = formatRelativeTime(e.storyDay, mem.clock.day, e.storyPeriod);
      const star = e.isCore ? ' ★' : '';
      lines.push(`- [${rel || `第${e.floor}楼`}]${star} ${e.text}`);
    });
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 10. Bootstrap
// ---------------------------------------------------------------------------

let extensionInitialized = false;

function mountExtensionsMenuBackup() {
  try {
    const menu = document.getElementById('extensionsMenu');
    if (!menu || document.getElementById('mn-ext-menu-item')) return;
    const item = document.createElement('div');
    item.id = 'mn-ext-menu-item';
    item.className = 'list-group-item flex-container flexGap5';
    item.style.cursor = 'pointer';
    item.innerHTML = `<span style="display:inline-flex;align-items:center;color:#d97762;">${DOODLES.bow}</span><span>打开记忆小本 Pro</span>`;
    item.addEventListener('click', () => {
      openDrawer();
      const menuBtn = document.getElementById('extensionsMenuButton');
      if (menuBtn && menu.style.display !== 'none') menuBtn.click();
    });
    menu.appendChild(item);
  } catch (err) {
    console.warn(`[${MODULE_NAME}] menu item mount skipped:`, err);
  }
}

function initExtension() {
  if (extensionInitialized) {
    mountUI();
    mountExtensionsMenuBackup();
    rebuildMemoryState();
    updateFabDot();
    return;
  }

  const ctx = getContextSafe();
  if (!ctx || !document.body) return;
  extensionInitialized = true;

  try { getSettings(); } catch (err) { console.warn(`[${MODULE_NAME}] getSettings failed:`, err); }
  try { registerMessageFormatterHook(); } catch (err) { console.warn(`[${MODULE_NAME}] formatter hook failed:`, err); }
  try { registerMemoryMacro(); } catch (err) { console.warn(`[${MODULE_NAME}] macro register failed:`, err); }
  try { mountUI(); } catch (err) { console.error(`[${MODULE_NAME}] mountUI failed:`, err); }
  try { mountExtensionsMenuBackup(); } catch (_) {}
  try {
    rebuildMemoryState();
    updateFabDot();
  } catch (err) {
    console.warn(`[${MODULE_NAME}] initial rebuild failed:`, err);
  }

  const { eventSource, event_types } = ctx;
  if (!eventSource || !event_types) return;

  const refreshAll = (markUnread = false) => {
    const prevCount = uiState.cachedMemory?.episodes?.length || 0;
    const nextMem = rebuildMemoryState();
    if (markUnread && !uiState.isOpen && nextMem.episodes.length > prevCount) {
      uiState.hasUnread = true;
    }
    updateFabDot();
    if (uiState.isOpen) renderDrawer();
  };

  if (event_types.APP_READY) {
    eventSource.on(event_types.APP_READY, () => {
      mountUI();
      mountExtensionsMenuBackup();
      refreshAll(false);
    });
  }

  if (event_types.CHAT_CHANGED) {
    eventSource.on(event_types.CHAT_CHANGED, () => {
      uiState.hasUnread = false;
      uiState.lastRecallMap.clear();
      uiState.lastTraces = [];
      refreshAll(false);
      setTimeout(() => {
        const mem = uiState.cachedMemory;
        if (mem) {
          for (const msgIdx of mem.perFloorSummary.keys()) attachMessageStamp(msgIdx);
        }
      }, 180);
    });
  }

  if (event_types.MESSAGE_RECEIVED) eventSource.on(event_types.MESSAGE_RECEIVED, () => refreshAll(true));
  if (event_types.MESSAGE_SWIPED) eventSource.on(event_types.MESSAGE_SWIPED, () => refreshAll(false));
  if (event_types.MESSAGE_EDITED) eventSource.on(event_types.MESSAGE_EDITED, () => refreshAll(false));
  if (event_types.MESSAGE_DELETED) eventSource.on(event_types.MESSAGE_DELETED, () => refreshAll(false));

  if (event_types.CHARACTER_MESSAGE_RENDERED) {
    eventSource.on(event_types.CHARACTER_MESSAGE_RENDERED, (messageId) => {
      rebuildMemoryState();
      attachMessageStamp(messageId);
    });
  }

  console.log(`[${MODULE_NAME}] 记忆小本 Pro v3.0.2 已就绪`);
}

(function boot() {
  const ensureVisible = () => {
    if (!document.body) return;
    try { mountUI(); } catch (err) { console.error(`[${MODULE_NAME}] early mountUI failed:`, err); }
    try { mountExtensionsMenuBackup(); } catch (_) {}
  };

  let attempts = 0;
  const tryBoot = () => {
    attempts++;
    ensureVisible();
    const ctx = getContextSafe();
    if (ctx && document.body) {
      initExtension();
      return;
    }
    if (attempts < 120) {
      setTimeout(tryBoot, 300);
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', tryBoot, { once: true });
  } else {
    tryBoot();
  }
})();
