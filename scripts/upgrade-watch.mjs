#!/usr/bin/env node
/**
 * upgrade-watch.mjs — vigia de mudança upstream do @leonardobora/mcp-wordpress.
 *
 * Não instala, não commita, não abre PR. Compara o mundo (npm, wp.org, GitHub)
 * contra o último estado visto (lido de fora, via --previous) e imprime um
 * relatório markdown + digest canônico do payload.
 *
 * Ajustes vindos do veredito do @forge (15/12/2026):
 *  - uma linha por dependência direta; ALTO é o que CRUZA a faixa do caret;
 *  - `@modelcontextprotocol/server` (v2) e `server-legacy` entram como sinal próprio;
 *  - WP core junto da imagem pinada do compose de integração (para o run contra latest);
 *  - Elementor junto dos code paths do repo que tocam Elementor;
 *  - dedupe por hash do payload canônico {signal, from, to};
 *  - estado anterior vem de fora (--previous), porque o workflow é contents: read.
 *
 * Zero dependências (Node >= 20, fetch global).
 */
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const REPO = opt("--repo", process.env.WATCH_REPO || "leonardobora/mcp-wordpress");
const PREV_PATH = opt("--previous", "");
const UA = { "user-agent": "mcp-wordpress-upgrade-watch/2" };
const GH = process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {};
const BRANCHES = ["master", "main"];

async function fetchText(url, headers = {}) {
  const res = await fetch(url, { headers: { ...UA, ...headers } });
  if (!res.ok) return { error: `HTTP ${res.status}` };
  return { text: await res.text() };
}
async function fetchJson(url, headers = {}) {
  const r = await fetchText(url, headers);
  if (r.error) return r;
  try {
    return JSON.parse(r.text);
  } catch {
    return { error: "resposta não é JSON" };
  }
}
async function repoFile(path) {
  for (const b of BRANCHES) {
    const r = await fetchText(`https://raw.githubusercontent.com/${REPO}/${b}/${path}`);
    if (!r.error) return r.text;
  }
  return null;
}

/* ---------- semver mínimo (sem dependência) ---------- */
const clean = (v) => String(v || "").replace(/^[\^~>=v\s]+/, "").trim();
const parts = (v) => clean(v).split(".").map((n) => parseInt(n, 10) || 0);
function cmp(a, b) {
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}
/** Teto da faixa declarada: `^1.12.1` -> 2.0.0; `^0.2.3` -> 0.3.0; `~1.2.3` -> 1.3.0 */
function rangeUpper(range) {
  const raw = String(range || "").trim();
  const v = clean(raw);
  const [maj, min] = parts(v);
  if (raw.startsWith("^")) return maj > 0 ? `${maj + 1}.0.0` : `0.${(min || 0) + 1}.0`;
  if (raw.startsWith("~")) return `${maj}.${(min || 0) + 1}.0`;
  return v || "0.0.0";
}

/* ---------- fontes ---------- */
async function npmLatest(pkg) {
  const d = await fetchJson(`https://registry.npmjs.org/${pkg.replace("/", "%2f")}`);
  if (d.error) return { error: d.error };
  const latest = d["dist-tags"]?.latest ?? null;
  const meta = latest ? d.versions?.[latest] ?? {} : {};
  return {
    latest,
    published: latest ? d.time?.[latest] ?? null : null,
    deprecated: meta.deprecated ? String(meta.deprecated).slice(0, 160) : null,
  };
}
async function ghLatestRelease(repo) {
  const r = await fetchJson(`https://api.github.com/repos/${repo}/releases/latest`, GH);
  if (r.error) return { error: r.error };
  return { tag: r.tag_name ?? null, published: r.published_at ?? null };
}
async function wpCore() {
  const d = await fetchJson("https://api.wordpress.org/core/version-check/1.7/");
  if (d.error) return { error: d.error };
  const o = d.offers?.[0] ?? {};
  return { version: o.version ?? null, phpMin: o.php_version ?? null };
}
async function wpPlugin(slug) {
  const d = await fetchJson(
    `https://api.wordpress.org/plugins/info/1.2/?action=plugin_information&request%5Bslug%5D=${slug}`,
  );
  if (d.error) return { error: d.error };
  return { version: d.version ?? null, tested: d.tested ?? null, requiresPhp: d.requires_php ?? null };
}
/** Paths do repo que tocam Elementor, via git tree. */
async function elementorPaths() {
  for (const b of BRANCHES) {
    const d = await fetchJson(`https://api.github.com/repos/${REPO}/git/trees/${b}?recursive=1`, GH);
    if (d.error || !Array.isArray(d.tree)) continue;
    return d.tree
      .map((t) => t.path)
      .filter((p) => /elementor/i.test(p) && /\.(js|mjs|php|json)$/.test(p))
      .slice(0, 12);
  }
  return [];
}

/* ---------- estado anterior ---------- */
let previous = null;
if (PREV_PATH) {
  try {
    previous = JSON.parse(await readFile(PREV_PATH, "utf8"));
  } catch {
    previous = null;
  }
}
const prevSources = previous?.sources ?? {};

/* ---------- coleta ---------- */
const pkgText = await repoFile("package.json");
let pkg = { dependencies: {} };
try {
  pkg = JSON.parse(pkgText || "{}");
} catch {
  /* segue com vazio */
}
const deps = Object.entries(pkg.dependencies || {});
const compose = (await repoFile("test/integration/docker-compose.yml")) || "";
const pinnedWpImage = (compose.match(/image:\s*(wordpress:[^\s]+)/) || [])[1] || null;

const [depInfo, sdkV2, legacy, ghRel, wp, elementor, elPaths] = await Promise.all([
  Promise.all(deps.map(async ([name, range]) => [name, range, await npmLatest(name)])),
  npmLatest("@modelcontextprotocol/server"),
  npmLatest("@modelcontextprotocol/server-legacy"),
  ghLatestRelease("modelcontextprotocol/typescript-sdk"),
  wpCore(),
  wpPlugin("elementor"),
  elementorPaths(),
]);

/* ---------- sinais ---------- */
const payload = [];
const notes = [];
const add = (level, signal, from, to, detail, action) => {
  payload.push({ level, signal, from: from ?? null, to: to ?? null });
  notes.push({ level, signal, detail, action });
};

for (const [name, range, info] of depInfo) {
  if (info.error || !info.latest) {
    notes.push({ level: "INFO", signal: `dep:${name}`, detail: `npm ilegível (${info.error})`, action: "-" });
    continue;
  }
  const upper = rangeUpper(range);
  if (cmp(info.latest, upper) >= 0) {
    add(
      "ALTO",
      `dep:${name}`,
      range,
      info.latest,
      `\`${name}\` declarado \`${range}\` — latest **${info.latest}** cruza o teto da faixa (${upper}): é major novo, isso é migração.`,
      `ler a release e migrar para \`${name}@${info.latest}\``,
    );
  } else if (cmp(info.latest, clean(range)) > 0) {
    add(
      "MEDIO",
      `dep:${name}`,
      range,
      info.latest,
      `\`${name}\` declarado \`${range}\`; latest **${info.latest}** ainda cabe na faixa — bump de lock, não de major.`,
      "bump do lock + rodar a suíte",
    );
  }
}

if (!sdkV2.error && sdkV2.latest) {
  add(
    "INFO",
    "pkg:mcp-server-v2",
    null,
    sdkV2.latest,
    `linha v2 do SDK do MCP é \`@modelcontextprotocol/server@${sdkV2.latest}\` (publicada ${sdkV2.published}); \`server-legacy@${legacy.latest ?? "?"}\` é o transporte SSE/OAuth v1 congelado para migração.`,
    "acompanhar a migração junto do sinal da dependência v1",
  );
}

if (!wp.error && wp.version) {
  add(
    "INFO",
    "wp:core",
    prevSources?.wp?.version ?? null,
    wp.version,
    `WordPress core disponível: **${wp.version}** (PHP mín ${wp.phpMin}). Imagem pinada do compose de integração: \`${pinnedWpImage || "desconhecida"}\`.`,
    "rodar o job de integração contra latest (a imagem pinada fica intacta)",
  );
}

if (!elementor.error && elementor.version) {
  add(
    "INFO",
    "elementor:version",
    prevSources?.elementor?.version ?? null,
    elementor.version,
    `Elementor no wp.org: **${elementor.version}** (tested up to ${elementor.tested}, PHP mín ${elementor.requiresPhp}). Code paths do repo que tocam Elementor: ${elPaths.length ? elPaths.map((p) => "`" + p + "`").join(", ") : "nenhum encontrado"}.`,
    "major do builder exige staging — nunca `update/plugins` sem slug",
  );
}

if (!ghRel.error && ghRel.tag) {
  notes.push({
    level: "INFO",
    signal: "gh:typescript-sdk",
    detail: `release mais recente do typescript-sdk: ${ghRel.tag} (${ghRel.published})`,
    action: "-",
  });
}

/* ---------- digest canônico (valores correntes, não deltas) ---------- */
// O hash tem de ser estável entre runs sem mudança real. Por isso o canônico é o
// mapa de valores correntes (signal -> valor observado), não o par from/to.
const current = {};
for (const [name, , info] of depInfo) current[`dep:${name}`] = info.latest ?? null;
current["wp:core"] = wp.version ?? null;
current["elementor:version"] = elementor.version ?? null;
current["pkg:mcp-server-v2"] = sdkV2.latest ?? null;
const canonical = Object.keys(current)
  .sort()
  .map((signal) => ({ signal, to: current[signal] }));
const digest = createHash("sha256").update(JSON.stringify(canonical)).digest("hex").slice(0, 16);

// O que mudou desde o estado anterior (só para leitura humana).
const prevValues = new Map((previous?.payload ?? []).map((p) => [p.signal, p.to]));
const deltas = canonical.filter((c) => prevValues.has(c.signal) && prevValues.get(c.signal) !== c.to);

const snapshot = {
  checkedAt: new Date().toISOString(),
  repo: REPO,
  payload: canonical,
  sources: {
    deps: Object.fromEntries(depInfo.map(([n, r, i]) => [n, { range: r, latest: i.latest ?? null }])),
    wp: { version: wp.version ?? null, pinnedImage: pinnedWpImage },
    elementor: { version: elementor.version ?? null },
    mcpServerV2: sdkV2.latest ?? null,
  },
};

/* ---------- relatório ---------- */
const L = [];
L.push(`# upgrade-watch — ${REPO}`);
L.push("");
L.push(`Checado ${snapshot.checkedAt} · digest \`${digest}\``);
L.push("");
if (!previous) {
  L.push("_Sem estado anterior: este é o baseline._");
  L.push("");
} else if (deltas.length) {
  L.push("## Mudou desde o último check");
  L.push("");
  for (const d of deltas) L.push(`- \`${d.signal}\`: ${prevValues.get(d.signal) ?? "—"} -> **${d.to}**`);
  L.push("");
} else {
  L.push("_Nada mudou desde o último check._");
  L.push("");
}
L.push("## Sinais");
L.push("");
for (const n of notes) {
  L.push(`### [${n.level}] ${n.signal}`);
  L.push("");
  L.push(n.detail);
  if (n.action && n.action !== "-") L.push(`\nAção: ${n.action}`);
  L.push("");
}

L.push("## Estado lido");
L.push("");
L.push("| Fonte | Valor |");
L.push("|---|---|");
for (const [name, range, info] of depInfo) {
  L.push(`| \`${name}\` | declarado ${range} · npm ${info.latest ?? "erro"} |`);
}
L.push(`| \`@modelcontextprotocol/server\` (v2) | ${sdkV2.latest ?? "erro"} |`);
L.push(`| \`@modelcontextprotocol/server-legacy\` | ${legacy.latest ?? "erro"} |`);
L.push(`| WP core | ${wp.version ?? "erro"} (compose pinado em ${pinnedWpImage || "?"}) |`);
L.push(`| Elementor | ${elementor.version ?? "erro"} |`);
L.push("");
L.push(`<!-- upgrade-watch-state:${JSON.stringify(snapshot)} -->`);
L.push(`<!-- watch-digest: ${digest} -->`);

console.log(L.join("\n"));
console.error(
  `[upgrade-watch] digest=${digest} sinais=${payload.length} altos=${payload.filter((p) => p.level === "ALTO").length}`,
);
