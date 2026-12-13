// Gera o cartao de estatisticas do perfil, contando tambem os repositorios
// privados da organizacao (onde esta quase todo o trabalho).
//
// Substitui os cards do github-readme-stats, que so enxergavam repositorio
// publico: a opcao count_private foi removida de la, e o card de linguagens
// so olha os repositorios da conta pessoal.
//
// Uso: node estatisticas.mjs <saida.svg>
//
// STATS_TOKEN   token com leitura dos repositorios da organizacao. Com ele,
//               tudo e recalculado e gravado em .github/dados/estatisticas.json.
// GITHUB_TOKEN  token padrao do Actions. Sem o STATS_TOKEN, so o total de
//               contribuicoes e atualizado; o resto vem do ultimo JSON gravado,
//               e o cartao mostra a data dessa medicao.
//
// O JSON guarda apenas totais. Nome de repositorio privado nunca sai daqui.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const USUARIO = "vitorrfl";
const ORG = "tecnosuporte";
const DADOS = fileURLToPath(new URL("../dados/estatisticas.json", import.meta.url));

const FUNDO = "#0a0a0a";
const BORDA = "#262626";
const TEXTO = "#f5f5f5";
const APAGADO = "#a3a3a3";
const VERDE = "#4ade80";

// Cor fixa por linguagem: nao muda se a ordem mudar.
const CORES = {
  TypeScript: "#338ced",
  HTML: "#e76624",
  JavaScript: "#00a888",
  Python: "#d28e05",
  CSS: "#e24d8b",
};
const COR_OUTRAS = "#737373";

async function graphql(token, query, variables = {}) {
  const r = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const corpo = await r.json();
  if (!r.ok || corpo.errors) {
    throw new Error(`API do GitHub (${r.status}): ${JSON.stringify(corpo.errors ?? corpo.message)}`);
  }
  return corpo.data;
}

async function buscaContribuicoes(token) {
  const d = await graphql(
    token,
    `query($u: String!) { user(login: $u) { contributionsCollection {
       contributionCalendar { totalContributions } } } }`,
    { u: USUARIO },
  );
  return d.user.contributionsCollection.contributionCalendar.totalContributions;
}

async function listaRepos(token) {
  const repos = [];
  for (const dono of [USUARIO, ORG]) {
    let cursor = null;
    do {
      const d = await graphql(
        token,
        `query($dono: String!, $cursor: String) { repositoryOwner(login: $dono) {
           repositories(first: 50, after: $cursor, isFork: false, ownerAffiliations: OWNER) {
             pageInfo { hasNextPage endCursor }
             nodes { name isPrivate
               languages(first: 30) { edges { size node { name } } } } } } }`,
        { dono, cursor },
      );
      const p = d.repositoryOwner.repositories;
      repos.push(...p.nodes.map((n) => ({ ...n, dono })));
      cursor = p.pageInfo.hasNextPage ? p.pageInfo.endCursor : null;
    } while (cursor);
  }
  return repos;
}

// Identificadores dos commits do usuario na branch principal, no ultimo ano.
async function commitsDoRepo(token, repo, idUsuario, desde) {
  const oids = [];
  let cursor = null;
  do {
    const d = await graphql(
      token,
      `query($dono: String!, $nome: String!, $id: ID!, $desde: GitTimestamp!, $cursor: String) {
         repository(owner: $dono, name: $nome) { defaultBranchRef { target { ... on Commit {
           history(first: 100, after: $cursor, since: $desde, author: { id: $id }) {
             pageInfo { hasNextPage endCursor } nodes { oid } } } } } } }`,
      { dono: repo.dono, nome: repo.name, id: idUsuario, desde, cursor },
    );
    const h = d.repository.defaultBranchRef?.target.history;
    if (!h) break;
    oids.push(...h.nodes.map((n) => n.oid));
    cursor = h.pageInfo.hasNextPage ? h.pageInfo.endCursor : null;
  } while (cursor);
  return oids;
}

async function mede(token, anterior) {
  const d = await graphql(
    token,
    `query($u: String!, $pr: String!, $issue: String!) {
       user(login: $u) { id }
       prs: search(type: ISSUE, query: $pr) { issueCount }
       issues: search(type: ISSUE, query: $issue) { issueCount } }`,
    { u: USUARIO, pr: `is:pr author:${USUARIO}`, issue: `is:issue author:${USUARIO}` },
  );
  const prs = d.prs.issueCount;
  const issues = d.issues.issueCount;
  const repos = await listaRepos(token);

  // Token sem acesso total nao da erro: a API so devolve menos coisa. Sem esta
  // checagem o cartao voltaria a mostrar numero pela metade, sem avisar.
  if (!repos.some((r) => r.isPrivate)) throw new Error("o token nao enxerga os repositorios privados");
  if (anterior && prs < anterior.prs * 0.9) throw new Error("o token nao enxerga todos os PRs");
  if (anterior && issues < anterior.issues * 0.9) throw new Error("o token nao enxerga todas as issues");

  const desde = new Date();
  desde.setFullYear(desde.getFullYear() - 1);
  const commits = new Set(); // Set: historico copiado entre repos conta uma vez
  const bytes = {};
  let projetos = 0;
  for (const repo of repos) {
    const oids = await commitsDoRepo(token, repo, d.user.id, desde.toISOString());
    if (!oids.length) continue; // linguagem so conta onde houve commit do usuario
    projetos++;
    oids.forEach((o) => commits.add(o));
    for (const { size, node } of repo.languages.edges) bytes[node.name] = (bytes[node.name] ?? 0) + size;
  }

  const total = Object.values(bytes).reduce((a, b) => a + b, 0);
  const linguagens = Object.entries(bytes)
    .filter(([nome]) => CORES[nome])
    .sort((a, b) => b[1] - a[1])
    .map(([nome, n]) => ({ nome, pct: +((n / total) * 100).toFixed(1) }));
  const outras = 100 - linguagens.reduce((a, l) => a + l.pct, 0);
  if (outras >= 0.05) linguagens.push({ nome: "Outras", pct: +outras.toFixed(1) });

  return { medidoEm: new Date().toISOString().slice(0, 10), commits: commits.size, prs, issues, projetos, linguagens };
}

const num = (n) => n.toLocaleString("pt-BR");

function montaSvg(d) {
  const L = 1000;
  const A = 300;
  const M = 40;
  const largura = L - M * 2;
  const data = new Date(`${d.medidoEm}T12:00:00Z`).toLocaleDateString("pt-BR", { timeZone: "UTC" });
  const p = [];

  const numeros = [
    ["Contribuições", d.contribuicoes],
    ["Commits", d.commits],
    ["Pull requests", d.prs],
    ["Issues", d.issues],
    ["Repositórios", d.projetos],
  ];
  const resumo =
    numeros.map(([r, v]) => `${r}: ${num(v)}`).join(", ") +
    ". Linguagens: " + d.linguagens.map((l) => `${l.nome} ${num(l.pct)}%`).join(", ");

  p.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${L}" height="${A}" viewBox="0 0 ${L} ${A}" ` +
      `font-family="Segoe UI, Ubuntu, sans-serif" role="img" aria-labelledby="t d">`,
    `<title id="t">Estatísticas do GitHub de Vitor Felipe</title><desc id="d">${resumo}</desc>`,
    `<rect x="0.5" y="0.5" width="${L - 1}" height="${A - 1}" rx="16" fill="${FUNDO}" stroke="${BORDA}"/>`,
    `<text x="${M}" y="42" fill="${TEXTO}" font-size="20" font-weight="600"><tspan fill="${VERDE}">$</tspan> Números do GitHub</text>`,
    `<text x="${L - M}" y="42" fill="${APAGADO}" font-size="14" text-anchor="end">` +
      `inclui repositórios privados · medido em ${data}</text>`,
  );

  const passo = largura / numeros.length;
  const notas = ["no último ano", "no último ano", "no total", "no total", "com commits no último ano"];
  numeros.forEach(([rotulo, valor], i) => {
    const x = M + passo * i;
    p.push(
      `<text x="${x}" y="84" fill="${APAGADO}" font-size="15">${rotulo}</text>`,
      `<text x="${x}" y="126" fill="${TEXTO}" font-size="38" font-weight="600">${num(valor)}</text>`,
      `<text x="${x}" y="148" fill="${APAGADO}" font-size="13">${notas[i]}</text>`,
    );
  });

  p.push(
    `<line x1="${M}" y1="174.5" x2="${L - M}" y2="174.5" stroke="${BORDA}"/>`,
    `<text x="${M}" y="206" fill="${APAGADO}" font-size="15">Linguagens</text>`,
    `<clipPath id="barra"><rect x="${M}" y="222" width="${largura}" height="10" rx="5"/></clipPath>`,
    `<g clip-path="url(#barra)">`,
  );
  let x = M;
  for (const l of d.linguagens) {
    const w = (l.pct / 100) * largura;
    p.push(
      `<rect x="${x.toFixed(1)}" y="222" width="${Math.max(w - 2, 1).toFixed(1)}" height="10" ` +
        `fill="${CORES[l.nome] ?? COR_OUTRAS}"/>`,
    );
    x += w;
  }
  p.push("</g>");

  const coluna = largura / d.linguagens.length;
  d.linguagens.forEach((l, i) => {
    const lx = M + coluna * i;
    p.push(
      `<circle cx="${lx + 5}" cy="259" r="5" fill="${CORES[l.nome] ?? COR_OUTRAS}"/>`,
      `<text x="${lx + 17}" y="264" fill="${TEXTO}" font-size="15">${l.nome} ` +
        `<tspan fill="${APAGADO}">${num(l.pct)}%</tspan></text>`,
    );
  });

  p.push("</svg>");
  return p.join("\n");
}

const saida = process.argv[2];
if (!saida) {
  console.error("uso: estatisticas.mjs <saida.svg>");
  process.exit(1);
}

const anterior = existsSync(DADOS) ? JSON.parse(readFileSync(DADOS, "utf8")) : null;
let dados = anterior;
if (process.env.STATS_TOKEN) {
  try {
    dados = await mede(process.env.STATS_TOKEN, anterior);
    mkdirSync(dirname(DADOS), { recursive: true });
    writeFileSync(DADOS, JSON.stringify(dados, null, 2) + "\n");
  } catch (e) {
    if (!anterior) throw e;
    console.log(`::warning::STATS_TOKEN falhou (${e.message}). Usando a medicao de ${anterior.medidoEm}.`);
  }
} else {
  if (!anterior) throw new Error("sem STATS_TOKEN e sem medicao anterior");
  console.log(`::warning::Sem STATS_TOKEN: usando a medicao de ${anterior.medidoEm}.`);
}

const contribuicoes = await buscaContribuicoes(process.env.GITHUB_TOKEN ?? process.env.STATS_TOKEN);
mkdirSync(dirname(saida) || ".", { recursive: true });
writeFileSync(saida, montaSvg({ ...dados, contribuicoes }));
console.log(`gerado: ${saida}`);
