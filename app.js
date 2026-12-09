'use strict';
/* Pools na Base. Lê posições da Uniswap v3 na Base, mostra as opções e monta cada transação
   para o dono confirmar na MetaMask. Sem dependências, sem servidor, sem guardar nada. */

// ---------- contratos (conferidos em 02/12/2026 na documentação oficial) ----------
// Uniswap: developers.uniswap.org/docs/protocols/v3/deployments/v3-base-deployments e sdk-core/src/addresses.ts
// USDC: developers.circle.com/stablecoins/usdc-contract-addresses ; WETH: docs.base.org (predeploy)
const REDE = '0x2105'; // Base, 8453
const C = {
  NPM:     '0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1',
  FACTORY: '0x33128a8fC17869897dcE68Ed026d694621f6FDfD',
  ROUTER:  '0x2626664c2603336E57B271c5C0b26F421741e481',
  QUOTER:  '0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a',
  WETH:    '0x4200000000000000000000000000000000000006',
  USDC:    '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
};
const NOME_CONTRATO = {
  [C.NPM.toLowerCase()]: 'Uniswap v3, gerenciador de posições',
  [C.ROUTER.toLowerCase()]: 'Uniswap, roteador de trocas (SwapRouter02)',
  [C.WETH.toLowerCase()]: 'WETH, o ETH embrulhado da Base',
  [C.USDC.toLowerCase()]: 'USDC, emitido pela Circle',
};
// seletores calculados por keccak256 da assinatura da função
const S = {
  balanceOf:'0x70a08231', tokenOfOwnerByIndex:'0x2f745c59', positions:'0x99fbab88', getPool:'0x1698ee82',
  slot0:'0x3850c7bd', tickSpacing:'0xd0c93a7c', decimals:'0x313ce567', symbol:'0x95d89b41', allowance:'0xdd62ed3e',
  approve:'0x095ea7b3', withdraw:'0x2e1a7d4d', multicall:'0xac9650d8', multicallPrazo:'0x5ae401dc',
  decreaseLiquidity:'0x0c49ccbe', collect:'0xfc6f7865', mint:'0x88316456', refundETH:'0x12210e8a',
  exactInputSingle:'0x04e45aaf', unwrapWETH9:'0x49404b7c', quote:'0xc6a5026a',
};
// o que cada contrato pode receber deste app (qualquer outra coisa é recusada antes da MetaMask)
const PERMITIDO = {
  [C.NPM.toLowerCase()]: [S.multicall, S.collect],
  [C.ROUTER.toLowerCase()]: [S.multicallPrazo],
  [C.WETH.toLowerCase()]: [S.withdraw],
  [C.USDC.toLowerCase()]: [S.approve],
};
const QUEM_PODE_GASTAR = [C.NPM.toLowerCase(), C.ROUTER.toLowerCase()];
const ESTE_CONTRATO = '0x0000000000000000000000000000000000000002'; // ADDRESS_THIS do SwapRouter02
const MAX128 = (1n << 128n) - 1n;
const RESERVA_ETH = 0.0015;
const DESLIZE_TROCA = 0.005, DESLIZE_POSICAO = 0.01, DESVIO_MAX = 0.015;
const FAIXAS = [
  { id:'estreita', r:0.05, nome:'Estreita', txt:'Rende mais enquanto o preço fica nela, mas sai cedo e pede remanejamento com frequência.' },
  { id:'media', r:0.10, nome:'Média', txt:'Meio-termo entre rendimento e tempo dentro da faixa.' },
  { id:'larga', r:0.20, nome:'Larga', txt:'Rende menos por dia, mas sai bem menos e precisa de pouca atenção.' },
];
// a faixa marcada: uma das fixas (r para cada lado) ou a escolhida no gráfico (piso e teto em dólar)
function faixaAtual() {
  const id = (document.querySelector('input[name=faixa]:checked') || {}).value || 'media';
  if (id === 'livre' && E.livre) return { id, nome: 'Sua faixa', livre: true, pa: E.livre.pa, pb: E.livre.pb };
  return FAIXAS.find(f => f.id === id) || FAIXAS[1];
}
const beiradas = (f, P) => f.livre ? [f.pa, f.pb] : [P * (1 - f.r), P * (1 + f.r)];
const RPCS = ['https://base-rpc.publicnode.com', 'https://mainnet.base.org'];

// ---------- utilidades ----------
const $ = id => document.getElementById(id);
const lc = s => (s || '').toLowerCase();
const h64 = x => {
  if (typeof x === 'string') return x.replace(/^0x/, '').toLowerCase().padStart(64, '0');
  let n = BigInt(x); if (n < 0n) n += 1n << 256n;
  return n.toString(16).padStart(64, '0');
};
const palavras = r => { const w = (r || '0x').slice(2), o = []; for (let i = 0; i + 64 <= w.length; i += 64) o.push(w.slice(i, i + 64)); return o; };
const uint = w => BigInt('0x' + (w || '0'));
const int = w => { const n = uint(w); return n >= (1n << 255n) ? n - (1n << 256n) : n; };
const end = w => '0x' + w.slice(24);
const textoAbi = r => { try { const w = palavras(r); const n = Number(uint(w[1])); return decodeURIComponent(w.slice(2).join('').slice(0, n * 2).replace(/(..)/g, '%$1')); } catch (e) { return '?'; } };
const fmt = (x, d = 2) => Number.isFinite(x) ? x.toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—';
const fmtQ = x => !Number.isFinite(x) ? '—' : x === 0 ? '0' : Math.abs(x) >= 10 ? fmt(x, 2) : Math.abs(x) >= 1 ? fmt(x, 4) : x.toLocaleString('pt-BR', { maximumSignificantDigits: 4 });
const usd = x => 'US$ ' + fmt(x, 2);
const brl = x => 'R$ ' + fmt(x, 2);
const curto = a => a ? a.slice(0, 6) + '…' + a.slice(-4) : '';
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const lerNum = s => { s = String(s || '').trim().replace(/\s/g, ''); if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.'); const n = parseFloat(s); return Number.isFinite(n) ? n : 0; };
const paraUnidade = (x, d) => { if (!(x > 0)) return 0n; const micro = BigInt(Math.floor(x * 1e6)); return d >= 6 ? micro * 10n ** BigInt(d - 6) : micro / 10n ** BigInt(6 - d); };
const deUnidade = (b, d) => Number(b) / 10 ** d;
const prazo = () => BigInt(Math.floor(Date.now() / 1000) + 600);

// codificação de bytes[] (para multicall)
function listaBytes(itens) {
  const limpos = itens.map(x => x.replace(/^0x/, ''));
  let cabeca = h64(limpos.length), corpo = '', pos = 32 * limpos.length;
  for (const it of limpos) {
    const pad = it + '0'.repeat((64 - (it.length % 64)) % 64);
    cabeca += h64(pos);
    corpo += h64(it.length / 2) + pad;
    pos += 32 + pad.length / 2;
  }
  return cabeca + corpo;
}
const multicall = itens => S.multicall + h64(32) + listaBytes(itens);
const multicallPrazo = itens => S.multicallPrazo + h64(prazo()) + h64(64) + listaBytes(itens);

// ---------- rede ----------
async function postar(corpo) {
  let ultimo;
  for (const url of RPCS) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) { ultimo = e; }
  }
  throw ultimo;
}
async function rpc(method, params) {
  const r = await postar({ jsonrpc: '2.0', id: 1, method, params });
  if (r.error) throw new Error(r.error.message || 'erro da rede');
  return r.result;
}
async function lote(chamadas) { // [[para, dados], ...] -> resultados
  const out = [];
  for (let i = 0; i < chamadas.length; i += 10) {
    const parte = chamadas.slice(i, i + 10);
    const r = await postar(parte.map((c, j) => ({ jsonrpc: '2.0', id: j, method: 'eth_call', params: [{ to: c[0], data: c[1] }, 'latest'] })));
    if (!Array.isArray(r)) throw new Error('resposta inesperada da rede');
    r.sort((a, b) => a.id - b.id).forEach(x => { if (x.error) throw new Error(x.error.message); out.push(x.result); });
  }
  return out;
}
const chamar = (para, dados, de, valor) => rpc('eth_call', [{ to: para, data: dados, ...(de ? { from: de } : {}), ...(valor ? { value: '0x' + valor.toString(16) } : {}) }, 'latest']);

// ---------- estado ----------
// explicação fechada atrás de um botão; lembra se estava aberta quando a tela é redesenhada
const expl = (id, titulo, html) => `<details class="extra" data-exp="${id}"${E.exp[id] ? ' open' : ''}><summary>${titulo}</summary>${html}</details>`;
const E = { exp: {}, aba: 'posicoes', teste: {}, testeDias: 30, conta: null, soLeitura: false, eth: null, usdBrl: null, pools: {}, saldo: null, posicoes: [], antes: {}, tokens: {} };
E.tokens[lc(C.WETH)] = { sim: 'ETH', d: 18 };
E.tokens[lc(C.USDC)] = { sim: 'USDC', d: 6 };

async function lerCoinbase() {
  const r = await fetch('https://api.coinbase.com/v2/exchange-rates?currency=ETH');
  const j = await r.json();
  E.eth = parseFloat(j.data.rates.USD);
  E.usdBrl = parseFloat(j.data.rates.BRL) / E.eth;
}
async function lerPools() {
  for (const fee of [500, 3000]) {
    const [p] = await lote([[C.FACTORY, S.getPool + h64(C.WETH) + h64(C.USDC) + h64(fee)]]);
    const ender = end(palavras(p)[0]);
    const [s0, ts] = await lote([[ender, S.slot0], [ender, S.tickSpacing]]);
    const w = palavras(s0), sqrtX96 = uint(w[0]), tick = Number(int(w[1]));
    const sp = Number(sqrtX96) / 2 ** 96; // raiz do preço em unidades brutas (USDC bruto por WETH bruto)
    E.pools[fee] = { fee, end: ender, sp, tick, espaco: Number(int(palavras(ts)[0])), preco: sp * sp * 1e12 };
  }
}
// taxas pagas por unidade de liquidez nos últimos 7 dias, pelo contador da própria pool (feeGrowthGlobal)
async function lerRendimento() {
  if (E.rend && Date.now() - E.rend.quando < 3600e3) return;
  // a Base faz um bloco a cada 0,2 s (eram 2 s): recua 7 dias por essa conta e mede o tempo de verdade pelos carimbos dos blocos
  const bloco = BigInt(await rpc('eth_blockNumber', [])), antes = '0x' + (bloco - 3024000n).toString(16);
  const hora = async b => Number(BigInt((await rpc('eth_getBlockByNumber', [b, false])).timestamp));
  const agora = await hora('0x' + bloco.toString(16)), dias = (agora - await hora(antes)) / 86400;
  const antes30 = '0x' + (bloco - 12960000n).toString(16), dias30 = (agora - await hora(antes30)) / 86400; // o mês, para comparar
  const r = {}, r30 = {};
  for (const fee of [500, 3000]) {
    const p = E.pools[fee].end, ler = async (sel, b) => uint(palavras(await rpc('eth_call', [{ to: p, data: sel }, b]))[0]);
    const g0 = await ler('0xf3058399', 'latest'), g1 = await ler('0x46141319', 'latest');
    const usdL = (d0, d1) => Number(d0) / 2 ** 128 / 1e18 * E.eth + Number(d1) / 2 ** 128 / 1e6;
    r[fee] = usdL(g0 - await ler('0xf3058399', antes), g1 - await ler('0x46141319', antes)) / dias; // US$ por unidade de liquidez por dia
    try { r30[fee] = usdL(g0 - await ler('0xf3058399', antes30), g1 - await ler('0x46141319', antes30)) / dias30; } catch (e) { /* sem histórico tão antigo */ }
  }
  E.rend = { quando: Date.now(), r, r30, dias30 };
}
// preço do ETH dia a dia (máxima e mínima) na Coinbase, para ver quantas vezes um dia inteiro coube numa faixa
async function lerVelas() {
  if (E.velas && Date.now() - E.velas.quando < 3600e3) return;
  const v = await (await fetch('https://api.exchange.coinbase.com/products/ETH-USD/candles?granularity=86400')).json();
  const dias = v.map(x => ({ t: x[0], min: +x[1], max: +x[2], abre: +x[3], fecha: +x[4] })).sort((a, b) => a.t - b.t).slice(-91);
  const mov = dias.slice(1).map((d, i) => Math.abs(d.fecha / dias[i].fecha - 1));
  E.velas = { quando: Date.now(), dias: dias.slice(-30), mexeDia: mov.reduce((a, b) => a + b, 0) / mov.length };
}
async function lerSaldos() {
  const eu = h64(E.conta);
  const [weth, usdc, aNpm, aRouter] = await lote([[C.WETH, S.balanceOf + eu], [C.USDC, S.balanceOf + eu], [C.USDC, S.allowance + eu + h64(C.NPM)], [C.USDC, S.allowance + eu + h64(C.ROUTER)]]);
  const eth = BigInt(await rpc('eth_getBalance', [E.conta, 'latest']));
  E.saldo = { eth, weth: uint(palavras(weth)[0]), usdc: uint(palavras(usdc)[0]), aprovNpm: uint(palavras(aNpm)[0]), aprovRouter: uint(palavras(aRouter)[0]) };
}
async function infoToken(t) {
  if (E.tokens[lc(t)]) return E.tokens[lc(t)];
  const [s, d] = await lote([[t, S.symbol], [t, S.decimals]]);
  return (E.tokens[lc(t)] = { sim: textoAbi(s).slice(0, 12), d: Number(uint(palavras(d)[0])) });
}
function quantias(L, sp, tl, tu) { // quantias brutas de uma liquidez L
  const sa = 1.0001 ** (tl / 2), sb = 1.0001 ** (tu / 2);
  if (sp <= sa) return [L * (sb - sa) / (sa * sb), 0];
  if (sp >= sb) return [0, L * (sb - sa)];
  return [L * (sb - sp) / (sp * sb), L * (sp - sa)];
}
async function lerPosicao(id) {
  const [pr] = await lote([[C.NPM, S.positions + h64(id)]]);
  const w = palavras(pr);
  const t0 = end(w[2]), t1 = end(w[3]), fee = Number(uint(w[4])), tl = Number(int(w[5])), tu = Number(int(w[6])), L = uint(w[7]);
  const [pa] = await lote([[C.FACTORY, S.getPool + h64(t0) + h64(t1) + h64(fee)]]);
  const pool = end(palavras(pa)[0]);
  const [s0] = await lote([[pool, S.slot0]]);
  const ws = palavras(s0), sp = Number(uint(ws[0])) / 2 ** 96, tick = Number(int(ws[1]));
  const i0 = await infoToken(t0), i1 = await infoToken(t1);
  const [b0, b1] = quantias(Number(L), sp, tl, tu);
  let taxa0 = 0, taxa1 = 0;
  try {
    const r = await chamar(C.NPM, S.collect + h64(id) + h64(E.conta) + h64(MAX128) + h64(MAX128), E.conta);
    const wr = palavras(r); taxa0 = deUnidade(uint(wr[0]), i0.d); taxa1 = deUnidade(uint(wr[1]), i1.d);
  } catch (e) { /* sem taxas legíveis */ }
  const escala = 10 ** (i0.d - i1.d), preco = t => 1.0001 ** t * escala;
  return { id, t0, t1, i0, i1, fee, tl, tu, L, pool, sp, tick, a0: b0 / 10 ** i0.d, a1: b1 / 10 ** i1.d, taxa0, taxa1,
    p: sp * sp * escala, pa: preco(tl), pb: preco(tu), dentro: tick >= tl && tick < tu, acima: tick >= tu };
}
// ---------- histórico da posição: quanto entrou, quanto saiu e quanto rendeu, tudo lido da rede ----------
const EV = {
  aumentou: '0x3067048beee31b25b2f1681f88dac838c8bba36af25bfb2b7cf7473a5847e35f', // IncreaseLiquidity
  diminuiu: '0x26f6a048ee9138f2c0ce266f322cb99228e8d619ae2bff30c67f8dcf9d2377b4', // DecreaseLiquidity
  coletou:  '0x40d0efd1a53d60ecbf40971b9daf7dc90178c3aadc7aab1765632738fa8b8f01', // Collect
};
E.hist = {}; // por posição, só nesta aba
async function blocoDeAbertura(id) {
  const existe = async b => { try { await rpc('eth_call', [{ to: C.NPM, data: '0x6352211e' + h64(id) }, '0x' + b.toString(16)]); return true; } catch (e) { return false; } };
  const topo = Number(BigInt(await rpc('eth_blockNumber', [])));
  let passo = 50000, lo = topo - passo;
  while (lo > 0 && await existe(lo)) { // volta até antes de a posição existir
    passo *= 2; if (passo > 13000000) throw new Error('posição de mais de 30 dias'); // 30 dias de blocos de 0,2 s
    lo = Math.max(0, topo - passo);
  }
  let hi = topo;
  while (hi - lo > 1) { const m = Math.floor((lo + hi) / 2); if (await existe(m)) hi = m; else lo = m; }
  return { abertura: hi, topo };
}
E.dolarDia = {};
async function dolarDoDia(dia) {
  if (!E.dolarDia[dia]) {
    const ler = async par => parseFloat((await (await fetch(`https://api.coinbase.com/v2/prices/${par}/spot?date=${dia}`)).json()).data.amount);
    E.dolarDia[dia] = (await ler('ETH-BRL')) / (await ler('ETH-USD'));
  }
  return E.dolarDia[dia];
}
async function lerHistorico(x) {
  const h = E.hist[x.id] || (E.hist[x.id] = { ate: null, eventos: [] });
  if (h.ate === null) { const r = await blocoDeAbertura(x.id); h.abertura = r.abertura; h.ate = r.abertura - 1;
    h.quando = Number(BigInt((await rpc('eth_getBlockByNumber', ['0x' + r.abertura.toString(16), false])).timestamp)) * 1000; }
  const topo = Number(BigInt(await rpc('eth_blockNumber', [])));
  for (let de = h.ate + 1; de <= topo; de += 50000) { // o nó público só busca 50 mil blocos por vez
    const ate = Math.min(topo, de + 49999);
    const logs = await rpc('eth_getLogs', [{ address: C.NPM, fromBlock: '0x' + de.toString(16), toBlock: '0x' + ate.toString(16), topics: [[EV.aumentou, EV.diminuiu, EV.coletou], '0x' + h64(x.id)] }]);
    for (const l of logs) {
      const w = palavras(l.data), bloco = Number(BigInt(l.blockNumber));
      const [s0] = await postar({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: x.pool, data: S.slot0 }, l.blockNumber] }).then(r => [r.result]);
      const sp = Number(uint(palavras(s0)[0])) / 2 ** 96, preco = sp * sp * 10 ** (x.i0.d - x.i1.d);
      const tipo = l.topics[0] === EV.aumentou ? 'aumentou' : l.topics[0] === EV.diminuiu ? 'diminuiu' : 'coletou';
      const a0 = deUnidade(uint(w[1]), x.i0.d), a1 = deUnidade(uint(w[2]), x.i1.d); // nos três eventos as quantias são a 2ª e a 3ª palavra
      let dolar = NaN; // reais por dólar no dia do evento, pela Coinbase
      if (tipo !== 'coletou') { try {
        const t = Number(BigInt((await rpc('eth_getBlockByNumber', [l.blockNumber, false])).timestamp)) * 1000;
        dolar = await dolarDoDia(new Date(t).toISOString().slice(0, 10));
      } catch (e) { /* sem cotação do dia, o real fica de fora */ } }
      h.eventos.push({ tipo, bloco, a0, a1, preco, dolar });
    }
    h.ate = ate;
  }
  return h;
}
// junta o histórico com o valor de agora
function resumo(x, h) {
  const pE = x.p; // preço de agora (token1 por token0)
  let posto = 0, tirado = 0, postoBrl = 0, tiradoBrl = 0, p0 = 0, p1 = 0, d0 = 0, d1 = 0, c0 = 0, c1 = 0, colTaxaUsd = 0;
  for (const e of h.eventos) {
    if (e.tipo === 'aumentou') { posto += e.a0 * e.preco + e.a1; postoBrl += (e.a0 * e.preco + e.a1) * e.dolar; p0 += e.a0; p1 += e.a1; }
    if (e.tipo === 'diminuiu') { d0 += e.a0; d1 += e.a1; tirado += e.a0 * e.preco + e.a1; tiradoBrl += (e.a0 * e.preco + e.a1) * e.dolar; }
    if (e.tipo === 'coletou') { c0 += e.a0; c1 += e.a1; }
  }
  // o que foi coletado além do que foi tirado é taxa
  const tx0 = Math.max(0, c0 - d0), tx1 = Math.max(0, c1 - d1);
  colTaxaUsd = tx0 * pE + tx1;
  const usd = (q0, q1) => valorUsd(x.i0.sim, q0) + valorUsd(x.i1.sim, q1);
  const fator = x.i1.sim === 'USDC' ? 1 : NaN; // só sabe valer em dólar quando o par é com USDC
  const agora = usd(x.a0, x.a1), taxasPendentes = usd(x.taxa0, x.taxa1), taxas = colTaxaUsd * fator + taxasPendentes;
  const guardado = usd(p0, p1); // as moedas postas, se tivessem ficado paradas na carteira até hoje
  const total = agora + taxas + tirado * fator;
  const dias = Math.max((Date.now() - h.quando) / 864e5, 1 / 24);
  return { posto: posto * fator, agora, taxas, total, resultado: total - posto * fator, roi: (total - posto * fator) / (posto * fator),
    guardado, porDia: taxas / dias, dias, quando: h.quando, tirado: tirado * fator,
    // em reais: o que entrou pela cotação do dia de cada depósito; o de hoje pela cotação de hoje
    postoBrl: postoBrl * fator, resultadoBrl: (agora + taxas) * fator * E.usdBrl + tiradoBrl * fator - postoBrl * fator };
}
async function lerPosicoes() {
  const eu = h64(E.conta);
  const [bal] = await lote([[C.NPM, S.balanceOf + eu]]);
  const n = Math.min(Number(uint(palavras(bal)[0])), 80);
  const ids = n ? (await lote(Array.from({ length: n }, (_, i) => [C.NPM, S.tokenOfOwnerByIndex + eu + h64(i)]))).map(r => uint(palavras(r)[0])) : [];
  const brutos = ids.length ? await lote(ids.map(id => [C.NPM, S.positions + h64(id)])) : [];
  const abertas = ids.filter((id, i) => { const w = palavras(brutos[i]); return w.length > 11 && (uint(w[7]) > 0n || uint(w[10]) > 0n || uint(w[11]) > 0n); });
  const out = [];
  for (const id of abertas) out.push(await lerPosicao(id));
  // exemplo para ver o desenho: ?posicao=<número> mostra uma posição de outra carteira, só no modo de leitura
  const ex = new URLSearchParams(location.search).get('posicao');
  if (E.soLeitura && /^\d{1,9}$/.test(ex || '')) { const y = await lerPosicao(BigInt(ex)); y.exemplo = true; out.push(y); }
  for (const x of out) { try { x.res = resumo(x, await lerHistorico(x)); } catch (e) { x.res = null; } }
  // fechadas: as três mais recentes, abertas nos últimos 30 dias, para o resultado não sumir quando você tira
  E.fechadas = [];
  const fechadas = ids.filter(id => !abertas.includes(id)).sort((a, b) => (a < b ? 1 : -1)).slice(0, 3);
  for (const id of fechadas) {
    try { const x = await lerPosicao(id); x.res = resumo(x, await lerHistorico(x)); if (x.res && x.res.posto > 0) E.fechadas.push(x); } catch (e) { /* antiga demais ou sem histórico */ }
  }
  return out;
}
const valorUsd = (sim, q) => sim === 'USDC' ? q : sim === 'ETH' ? q * E.eth : NaN;

// ---------- cotações (BTC, ETH, SOL em dólar; dólar em reais) ----------
const MOEDAS = [
  { id: 'BTC', nome: 'Bitcoin', par: 'BTC-USD' },
  { id: 'ETH', nome: 'Ethereum', par: 'ETH-USD' },
  { id: 'SOL', nome: 'Solana', par: 'SOL-USD' },
  { id: 'USD', nome: 'Dólar', par: null },
];
const NOME_VELA = { 1: '1 dia', 7: '1 semana', 15: '15 dias', 30: '1 mês' };
const isoDia = ms => new Date(ms).toISOString();
async function velasCoinbase(par) { // até 1 ano de fechamentos diários, em duas leituras (a Coinbase dá 300 por vez)
  const agora = Date.now(), dia = 864e5, url = (a, b) => `https://api.exchange.coinbase.com/products/${par}/candles?granularity=86400&start=${isoDia(a)}&end=${isoDia(b)}`;
  const [v1, v2] = await Promise.all([fetch(url(agora - 280 * dia, agora)), fetch(url(agora - 370 * dia, agora - 280 * dia))].map(p => p.then(r => r.json())));
  const mapa = new Map();
  for (const x of [].concat(Array.isArray(v2) ? v2 : [], Array.isArray(v1) ? v1 : [])) if (+x[5] > 0) mapa.set(x[0], { l: +x[1], h: +x[2], o: +x[3], v: +x[4] }); // vela sem volume é enchimento da Coinbase, não preço
  return [...mapa].sort((a, b) => a[0] - b[0]).map(([t, x]) => ({ t, ...x }));
}
async function velasDolar() { // fechamento do dólar em reais dia a dia; o primeiro item da AwesomeAPI é o de agora
  const d = await (await fetch('https://economia.awesomeapi.com.br/json/daily/USD-BRL/365')).json();
  const porDia = new Map();
  for (const x of d) { const t = +x.timestamp, k = new Date(t * 1000).toISOString().slice(0, 10); if (!porDia.has(k)) porDia.set(k, { t, v: +x.bid, h: +x.high, l: +x.low }); }
  const s = [...porDia.values()].sort((a, b) => a.t - b.t);
  s.forEach((x, i) => { x.o = i ? s[i - 1].v : x.v; x.h = Math.max(x.h || x.v, x.o, x.v); x.l = Math.min(x.l || x.v, x.o, x.v); }); // a AwesomeAPI não dá a abertura: vale o fechamento da véspera
  return s;
}
async function lerCotacoes() {
  if (E.cot && Date.now() - E.cot.quando < 600e3) return;
  const res = await Promise.all(MOEDAS.map(m => (m.par ? velasCoinbase(m.par) : velasDolar()).catch(() => [])));
  E.cot = { quando: Date.now(), serie: Object.fromEntries(MOEDAS.map((m, i) => [m.id, res[i]])) };
}
function desenharCotacoes() {
  const alvo = $('cotacoes'); if (!alvo || !E.cot) return;
  const dias = E.periodo || 30, desde = Date.now() / 1000 - dias * 86400;
  const dolar = E.cot.serie.USD.length ? E.cot.serie.USD[E.cot.serie.USD.length - 1].v : E.usdBrl;
  alvo.innerHTML = MOEDAS.map(m => {
    const s = E.cot.serie[m.id].filter(p => p.t >= desde);
    if (s.length < 2) return `<article class="cot"><p class="rot">${m.nome}</p><p class="suave peq">Não consegui ler agora.</p></article>`;
    const ult = s[s.length - 1].v, vari = ult / s[0].v - 1, sobe = vari >= 0;
    const preco = m.id === 'USD' ? brl(ult) : usd(ult), sub = m.id === 'USD' ? 'Um dólar em reais' : brl(ult * dolar);
    const menor = Math.min(...s.map(p => p.v)), maior = Math.max(...s.map(p => p.v));
    return `<article class="cot">
      <div class="graf-cab"><p class="rot">${m.nome}</p><span class="peq ${sobe ? 'ok' : 'alerta'}">${sobe ? '+' : '−'}${fmt(Math.abs(vari) * 100, 1)}%</span></div>
      <div class="preco">${preco}</div>
      <p class="preco-sub">${sub}</p>
      <svg data-moeda="${m.id}" class="${E.vela ? 'com-velas' : ''}" role="img" aria-label="${m.nome} nos últimos ${dias} dias${E.vela ? `, em velas de ${NOME_VELA[E.vela]}` : ''}: de ${m.id === 'USD' ? brl(s[0].v) : usd(s[0].v)} para ${preco}, mínima ${m.id === 'USD' ? brl(menor) : usd(menor)} e máxima ${m.id === 'USD' ? brl(maior) : usd(maior)}"></svg>
    </article>`;
  }).join('');
  desenharLinhasCot();
}
// junta os dias em velas de N dias, contando de hoje para trás (a última vela termina agora)
function agruparVelas(s, n) {
  const out = [];
  for (let fim = s.length; fim > 0; fim -= n) {
    const g = s.slice(Math.max(0, fim - n), fim);
    out.unshift({ t: g[0].t, o: g[0].o, v: g[g.length - 1].v, h: Math.max(...g.map(x => x.h)), l: Math.min(...g.map(x => x.l)) });
  }
  return out;
}
function desenharLinhasCot() {
  if (!E.cot) return;
  const dias = E.periodo || 30, desde = Date.now() / 1000 - dias * 86400;
  for (const svg of document.querySelectorAll('.cot svg[data-moeda]')) {
    const s = E.cot.serie[svg.dataset.moeda].filter(p => p.t >= desde), W = Math.max(svg.clientWidth || 240, 120), H = svg.clientHeight || 72, base = 14;
    if (s.length < 2) continue;
    const data = t => new Date(t * 1000).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
    const rodape = `<text x="0" y="${H - 2}">${data(s[0].t)}</text><text x="${W}" y="${H - 2}" text-anchor="end">hoje</text>`;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    if (E.vela) { // velas: corpo da abertura ao fechamento, pavio da mínima à máxima
      const v = agruparVelas(s, E.vela), passo = W / v.length, larg = Math.max(1, Math.min(passo * 0.7, 14));
      let lo = Math.min(...v.map(x => x.l)), hi = Math.max(...v.map(x => x.h)); const mg = (hi - lo) * 0.06 || hi * 0.01; lo -= mg; hi += mg;
      const y = p => 2 + (hi - p) / (hi - lo) * (H - base - 4);
      svg.innerHTML = v.map((c, i) => {
        const cx = passo * (i + 0.5), cl = c.v >= c.o ? 'sobe' : 'desce', topo = y(Math.max(c.o, c.v)), alt = Math.max(1, y(Math.min(c.o, c.v)) - topo);
        return `<g class="vela ${cl}"><line x1="${cx.toFixed(1)}" x2="${cx.toFixed(1)}" y1="${y(c.h).toFixed(1)}" y2="${y(c.l).toFixed(1)}"/><rect x="${(cx - larg / 2).toFixed(1)}" y="${topo.toFixed(1)}" width="${larg.toFixed(1)}" height="${alt.toFixed(1)}"/></g>`;
      }).join('') + rodape;
      continue;
    }
    const vs = s.map(p => p.v); let lo = Math.min(...vs), hi = Math.max(...vs); const mg = (hi - lo) * 0.08 || hi * 0.01; lo -= mg; hi += mg;
    const x = i => i * W / (s.length - 1), y = v => 2 + (hi - v) / (hi - lo) * (H - base - 4);
    svg.innerHTML = `<polyline class="${vs[vs.length - 1] >= vs[0] ? 'sobe' : 'desce'}" points="${vs.map((v, i) => x(i).toFixed(1) + ',' + y(v).toFixed(1)).join(' ')}"/>` + rodape;
  }
}

// ---------- pools para comparar, em várias redes (só leitura, pela GeckoTerminal) ----------
// Só entram pools em que as DUAS moedas estão nesta lista. Endereços conferidos na GeckoTerminal em 08/12/2026
// (nome, símbolo e volume): moeda com nome copiado, como os golpes que imitam o USDT, fica de fora.
const REDES_POOLS = {
  base: { nome: 'Base', busca: ['0x4200000000000000000000000000000000000006', '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf'],
    ok: { '0x4200000000000000000000000000000000000006': 'ETH', '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913': 'USDC', '0xfde4c96c8593536e31f229ea8f37b2ada2699bb2': 'USDT', '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf': 'BTC' } },
  eth: { nome: 'Ethereum', busca: ['0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', '0x2260fac5e5542a773aa44fbcfedf7c193bc2c599'],
    ok: { '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2': 'ETH', '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': 'USDC', '0xdac17f958d2ee523a2206206994597c13d831ec7': 'USDT', '0x2260fac5e5542a773aa44fbcfedf7c193bc2c599': 'BTC', '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf': 'BTC' } },
  arbitrum: { nome: 'Arbitrum', busca: ['0x82af49447d8a07e3bd95bd0d56f35241523fbab1', '0x2f2a2543b76a4166549f7aab2e75bef0aefc5b0f'],
    ok: { '0x82af49447d8a07e3bd95bd0d56f35241523fbab1': 'ETH', '0xaf88d065e77c8cc2239327c5edb3a432268e5831': 'USDC', '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9': 'USDT', '0x2f2a2543b76a4166549f7aab2e75bef0aefc5b0f': 'BTC', '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf': 'BTC' } },
  solana: { nome: 'Solana', busca: ['So11111111111111111111111111111111111111112', 'cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij'],
    ok: { So11111111111111111111111111111111111111112: 'SOL', EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC', Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT', cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij: 'BTC', '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh': 'BTC' } },
  bsc: { nome: 'BNB Chain', busca: ['0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c', '0x2170ed0880ac9a755fd29b2688956bd959f933f8', '0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c'],
    ok: { '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c': 'BNB', '0x55d398326f99059ff775485246999027b3197955': 'USDT', '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d': 'USDC', '0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c': 'BTC', '0x2170ed0880ac9a755fd29b2688956bd959f933f8': 'ETH' } },
};
const NOMES_DEX = [[/^uniswap[-_]?v4/, 'Uniswap v4'], [/^uniswap[-_]?v3|^uniswap_v3/, 'Uniswap v3'], [/^uniswap/, 'Uniswap'], [/^aero/, 'Aerodrome'], [/^pancakeswap/, 'PancakeSwap'],
  [/^raydium/, 'Raydium'], [/^orca/, 'Orca'], [/^meteora/, 'Meteora'], [/^curve/, 'Curve'], [/^fluid/, 'Fluid'], [/^balancer/, 'Balancer'], [/^sushi/, 'SushiSwap']];
const nomeDex = id => { for (const [r, n] of NOMES_DEX) if (r.test(id)) return n; return id.replace(/[-_]/g, ' '); };
async function lerPoolsRede(rede) {
  E.poolsRede = E.poolsRede || {};
  const ja = E.poolsRede[rede]; if (ja && Date.now() - ja.quando < 600e3) return ja;
  const R = REDES_POOLS[rede], ok = k => R.ok[rede === 'solana' ? k : k.toLowerCase()];
  const listas = await Promise.all(R.busca.map(t => fetch(`https://api.geckoterminal.com/api/v2/networks/${rede}/tokens/${t}/pools?page=1`, { headers: { accept: 'application/json' } })
    .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })));
  const vistos = new Map();
  for (const j of listas) for (const p of (j && j.data) || []) {
    const a = p.attributes, rel = p.relationships, t0 = rel.base_token.data.id.split('_').slice(1).join('_'), t1 = rel.quote_token.data.id.split('_').slice(1).join('_');
    const s0 = ok(t0), s1 = ok(t1), tvl = +a.reserve_in_usd || 0, vol = +((a.volume_usd || {}).h24) || 0;
    if (!s0 || !s1 || s0 === s1 || tvl < 250e3 || vistos.has(a.address)) continue; // par das moedas da lista, com pelo menos US$ 250 mil dentro
    const taxa = (/([\d.]+)%\s*$/.exec(a.name) || [])[1];
    vistos.set(a.address, { end: a.address, par: `${s0} / ${s1}`, dex: nomeDex(rel.dex.data.id), taxa: taxa ? +taxa / 100 : null, tvl, vol });
  }
  const pools = [...vistos.values()].sort((a, b) => b.vol - a.vol).slice(0, 12);
  return (E.poolsRede[rede] = { quando: Date.now(), pools });
}
async function verPools() {
  const el = $('listaPools'); if (!el) return;
  const rede = E.redePools || 'base';
  if (!(E.poolsRede && E.poolsRede[rede])) el.innerHTML = '<p class="suave">Lendo as pools…</p>';
  let r; try { r = await lerPoolsRede(rede); } catch (e) { if ((E.redePools || 'base') === rede) el.innerHTML = '<p class="alerta peq">Não consegui ler as pools agora (a GeckoTerminal limita as leituras por minuto). Tente de novo daqui a pouco.</p>'; return; }
  if ((E.redePools || 'base') !== rede) return; // trocou de rede enquanto lia
  const doApp = new Set(Object.values(E.pools).map(p => p.end.toLowerCase()));
  const linhas = r.pools.map(p => {
    const ano = p.taxa != null && p.tvl > 0 ? p.vol * p.taxa * 365 / p.tvl : null, app = rede === 'base' && doApp.has(p.end.toLowerCase());
    return `<tr${app ? ' class="do-app"' : ''}><td><a href="https://www.geckoterminal.com/${rede}/pools/${encodeURIComponent(p.end)}" target="_blank" rel="noopener noreferrer">${esc(p.par)}</a><small>${esc(p.dex)}${app ? ', a que este app usa' : ''}</small></td>
      <td>${p.taxa != null ? fmt(p.taxa * 100, p.taxa < 0.001 ? 3 : 2) + '%' : '<span class="suave">?</span>'}</td>
      <td>${mi(p.tvl)}</td><td>${mi(p.vol)}</td>
      <td>${ano != null ? fmt(ano * 100, 0) + '%' : '<span class="suave">?</span>'}</td></tr>`;
  }).join('');
  el.innerHTML = r.pools.length ? `<div class="il rolar"><table><thead><tr><th>Par e onde</th><th>Taxa</th><th>Dinheiro na pool, US$</th><th>Negociado em 24 h, US$</th><th>Rende por ano</th></tr></thead><tbody>${linhas}</tbody></table></div>`
    : '<p class="suave">Nenhuma pool dessas moedas com mais de US$ 250 mil nesta rede agora.</p>';
}
const mi = x => x >= 1e9 ? fmt(x / 1e9, 1) + ' bi' : x >= 1e6 ? fmt(x / 1e6, 1) + ' mi' : fmt(x / 1e3, 0) + ' mil';

// ---------- desenho ----------
function desenharMercado() {
  const p5 = E.pools[500];
  const desvio = p5 && E.eth ? p5.preco / E.eth - 1 : NaN;
  const ok = Math.abs(desvio) <= DESVIO_MAX;
  const dias = E.velas ? E.velas.dias : [];
  const varia = dias.length > 1 ? E.eth / dias[0].fecha - 1 : NaN;
  $('mercado').innerHTML = `
    <div class="graf-cab"><p class="rot">ETH agora${dias.length ? `, últimos ${dias.length} dias` : ''}</p>${Number.isFinite(varia) ? `<span class="peq ${varia >= 0 ? 'ok' : 'alerta'}">${varia >= 0 ? '+' : '−'}${fmt(Math.abs(varia) * 100, 0)}% em ${dias.length} dias</span>` : ''}</div>
    <div class="preco">${usd(E.eth)}</div>
    <p class="preco-sub">${brl(E.eth * E.usdBrl)}. Na pool de 0,05%: ${usd(p5 && p5.preco)}, <span class="${ok ? 'ok' : 'alerta'}">${ok ? 'confere com a Coinbase' : 'longe da Coinbase: ações bloqueadas'}</span>.</p>
    <svg class="grafico" id="grafico" role="img" aria-label="Preço do ETH nos últimos dias, com a faixa escolhida"></svg>
    ${expl('graf', 'O que é a faixa pintada', '<p class="suave peq" id="legendaGraf"></p>')}`;
  desenharGrafico();
}
// a linha do ETH dia a dia, com a faixa marcada embaixo pintada por cima: dá para ver em quais dias o preço ficou dentro
function desenharGrafico() {
  const svg = $('grafico'); if (!svg || !E.velas) return;
  const dias = E.velas.dias, W = Math.max(svg.clientWidth || 520, 240), H = 190, dir = 46, base = 20;
  const fee = +((document.querySelector('input[name=pool]:checked') || {}).value || 500);
  const f = faixaAtual();
  const P = E.pools[fee] ? E.pools[fee].preco : E.eth, c = E.pools[fee] ? compararFaixa(fee, f, 100) : null;
  const pa = c ? c.pa : beiradas(f, P)[0], pb = c ? c.pb : beiradas(f, P)[1]; // as mesmas beiradas do plano (arredondadas como a Uniswap)
  const vals = dias.map(d => d.fecha).concat([E.eth]);
  let lo = Math.min(pa, ...vals), hi = Math.max(pb, ...vals); const m = (hi - lo) * 0.06; lo -= m; hi += m;
  const x = i => i * (W - dir) / (vals.length - 1), y = v => 6 + (hi - v) / (hi - lo) * (H - base - 6);
  const rot = v => fmt(v, 0);
  const dataTxt = t => new Date(t * 1000).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
  const pontos = vals.map((v, i) => x(i).toFixed(1) + ',' + y(v).toFixed(1)).join(' ');
  const topoTxt = Math.max(...vals);
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = `<rect class="banda-g" x="0" y="${y(pb)}" width="${W - dir}" height="${y(pa) - y(pb)}"/>
    <polyline class="linha-g" points="${pontos}"/>
    <circle class="ponto" cx="${x(vals.length - 1)}" cy="${y(E.eth)}" r="3.5"/>
    <text x="${W - dir + 6}" y="${y(pb) + 4}">${rot(pb)}</text><text x="${W - dir + 6}" y="${y(pa) + 4}">${rot(pa)}</text>
    ${y(topoTxt) < y(pb) - 14 ? `<text x="${W - dir + 6}" y="${y(topoTxt) + 4}">${rot(topoTxt)}</text>` : ''}
    <text x="0" y="${H - 4}">${dataTxt(dias[0].t)}</text><text x="${W - dir}" y="${H - 4}" text-anchor="end">hoje</text>`;
  $('legendaGraf').textContent = f.livre
    ? `A faixa pintada é a sua, escolhida em "Abrir uma posição", de ${usd(pa)} a ${usd(pb)}.`
    : `A faixa pintada é a ${f.nome.toLowerCase()} (${fmt(f.r * 100, 0)}% para cada lado) marcada em "Abrir uma posição", de ${usd(pa)} a ${usd(pb)}, em volta do preço de hoje.`;
  desenharGrafFaixa();
}
function regua(x) {
  const lo = Math.min(x.pa, x.p) , hi = Math.max(x.pb, x.p), m = (hi - lo) * 0.25 || x.p * 0.05;
  const a = lo - m, b = hi + m, pos = v => ((v - a) / (b - a) * 100).toFixed(2) + '%';
  return `<div class="regua ${x.dentro ? '' : 'fora'}" role="img" aria-label="Faixa de ${fmt(x.pa, 2)} a ${fmt(x.pb, 2)}, preço agora ${fmt(x.p, 2)}">
    <div class="trilho"></div>
    <div class="banda" data-esq="${pos(x.pa)}" data-larg="${((x.pb - x.pa) / (b - a) * 100).toFixed(2)}%"></div>
    <div class="agulha" data-esq="${pos(x.p)}"><span>${fmt(x.p, 2)}</span></div>
    <div class="lim" data-esq="${pos(x.pa)}">${fmt(x.pa, 2)}</div>
    <div class="lim" data-esq="${pos(x.pb)}">${fmt(x.pb, 2)}</div>
  </div>`;
}
// a política de segurança da página proíbe estilo escrito no HTML; as posições entram por aqui
function posicionar(raiz) {
  raiz.querySelectorAll('[data-esq], [data-larg]').forEach(el => { if (el.dataset.esq) el.style.left = el.dataset.esq; if (el.dataset.larg) el.style.width = el.dataset.larg; });
}
const sinal = v => (v >= 0 ? '+' : '−') + usd(Math.abs(v));
function balanco(r, fechada) {
  if (!r || !Number.isFinite(r.posto)) return '';
  const quando = new Date(r.quando).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const tempo = r.dias < 1 ? `${fmt(r.dias * 24, 0)} horas` : `${fmt(r.dias, 1)} dias`;
  const vsGuardar = r.total - r.guardado;
  const frase1 = fechada
    ? (r.resultado >= 0 ? `Fechou ${usd(r.resultado)} acima do que colocou.` : `Fechou ${usd(-r.resultado)} abaixo do que colocou.`)
    : (r.resultado >= 0 ? `Já recuperou o que colocou e está ${usd(r.resultado)} acima.` : `Ainda não recuperou o que colocou: faltam ${usd(-r.resultado)}.`);
  const frase2 = vsGuardar >= 0
    ? `Comparado a ter guardado as moedas na carteira até hoje, a pool ficou ${usd(vsGuardar)} à frente.`
    : `Comparado a ter guardado as moedas na carteira até hoje, a pool ficou ${usd(-vsGuardar)} atrás: as taxas não cobriram o efeito da mudança de preço.`;
  const sinalPct = v => (v >= 0 ? '+' : '−') + fmt(Math.abs(v) * 100, 1) + '%';
  // em reais o resultado mistura duas coisas: o que a pool fez (em dólar) e o quanto o dólar mudou desde o depósito
  let frase3 = '';
  if (!fechada && Number.isFinite(r.resultadoBrl) && r.posto > 0) {
    const dEntao = r.postoBrl / r.posto, daPool = r.resultado * E.usdBrl, doDolar = r.resultadoBrl - daPool;
    const sb = v => (v >= 0 ? '+' : '−') + brl(Math.abs(v));
    frase3 = ` Em reais o número é outro porque o dólar foi de ${brl(dEntao)} para ${brl(E.usdBrl)}: dos ${sb(r.resultadoBrl)}, ${sb(daPool)} vêm da pool e ${sb(doDolar)} só da mudança do dólar.`;
  }
  return `<div class="balanco">
    <p class="suave peq">${fechada ? `Aberta em ${quando}.` : `Desde a abertura, em ${quando} (há ${tempo}).`}</p>
    <div class="linha"><span>Você colocou</span><b>${usd(r.posto)}</b></div>
    ${Number.isFinite(r.postoBrl) ? `<div class="linha"><span>Em reais, na época</span><b>${brl(r.postoBrl)} <span class="suave">(dólar a ${brl(r.postoBrl / r.posto)})</span></b></div>` : ''}
    ${!fechada && r.tirado > 0.005 ? `<div class="linha"><span>Já tirou</span><b>${usd(r.tirado)}</b></div>` : ''}
    <div class="linha"><span>${fechada ? 'Recebeu de volta, com as taxas' : 'Vale hoje, com as taxas'}</span><b>${usd(r.total)} <span class="suave">(${brl(r.total * E.usdBrl)})</span></b></div>
    <div class="linha"><span>Taxas ganhas</span><b>${usd(r.taxas)} <span class="suave">(${brl(r.taxas * E.usdBrl)})${fechada ? '' : `, cerca de ${usd(r.porDia)} por dia`}</span></b></div>
    <div class="linha"><span>Resultado</span><b class="${r.resultado >= 0 ? 'ok' : 'alerta'}">${sinal(r.resultado)} (${sinalPct(r.roi)})</b></div>
    ${Number.isFinite(r.resultadoBrl) ? `<div class="linha"><span>Resultado em reais</span><b class="${r.resultadoBrl >= 0 ? 'ok' : 'alerta'}">${r.resultadoBrl >= 0 ? '+' : '−'}${brl(Math.abs(r.resultadoBrl))} (${sinalPct(r.resultadoBrl / r.postoBrl)})</b></div>` : ''}
    <div class="linha"><span>Se tivesse guardado até hoje</span><b>${usd(r.guardado)}</b></div>
    <p class="peq">${frase1} ${frase2}${frase3}</p>
  </div>`;
}
// fechadas: uma linha cada; o detalhe abre ao tocar
function desenharFechadas() {
  if (!E.fechadas || !E.fechadas.length) return '';
  const pct = v => (v >= 0 ? '+' : '−') + fmt(Math.abs(v) * 100, 1) + '%';
  return `<h3 class="sub">Fechadas</h3>` + E.fechadas.map(x => {
    const r = x.res, quando = new Date(r.quando).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    return `<details class="fechada"><summary>
      <span>Nº ${x.id}, ${esc(x.i0.sim)} com ${esc(x.i1.sim)} ${fmt(x.fee / 10000, 2)}%</span><b class="${r.resultado >= 0 ? 'ok' : 'alerta'}">${sinal(r.resultado)} (${pct(r.roi)})</b>
      <small>${quando}: colocou ${usd(r.posto)}, voltou ${usd(r.total)}</small><small>taxas ${usd(r.taxas)}</small>
    </summary>${balanco(r, true)}</details>`;
  }).join('');
}
// as fechadas numa frase só
function fraseFechadas() {
  const f = E.fechadas || []; if (!f.length) return '';
  const res = f.reduce((a, x) => a + x.res.resultado, 0), tx = f.reduce((a, x) => a + x.res.taxas, 0);
  const qual = f.length === 1 ? 'A que você fechou deu' : `As ${f.length} que você fechou deram`;
  return ` ${qual} <b class="${res >= 0 ? 'ok' : 'alerta'}">${sinal(res)}</b> no total, com ${usd(tx)} de taxas ganhas.`;
}
function desenharPosicoes() {
  const el = $('posicoes');
  if (!E.conta) { el.innerHTML = '<p class="suave">Conecte a carteira para ver as suas posições na Uniswap.</p>'; return; }
  if (!E.posicoes.length) { el.innerHTML = `<p class="frase">Nenhuma aberta agora.${fraseFechadas()}</p><div class="acoes"><button type="button" class="principal" data-aba="abrir">Abrir uma posição</button></div>` + desenharFechadas(); return; }
  el.innerHTML = E.posicoes.map(x => {
    const s0 = x.i0.sim, s1 = x.i1.sim;
    const v = valorUsd(s0, x.a0) + valorUsd(s1, x.a1), vt = valorUsd(s0, x.taxa0) + valorUsd(s1, x.taxa1);
    const estado = x.dentro
      ? `<span class="estado ok">Rendendo.</span> O preço está dentro da faixa. Falta ${fmt((x.pb / x.p - 1) * 100, 1)}% para sair por cima e ${fmt((1 - x.pa / x.p) * 100, 1)}% por baixo.`
      : x.acima
        ? `<span class="estado alerta">Parada.</span> O ${esc(s0)} subiu acima do teto da faixa. A posição virou toda ${esc(s1)} e não rende taxas enquanto o preço não voltar.`
        : `<span class="estado alerta">Parada.</span> O ${esc(s0)} caiu abaixo do piso da faixa. A posição virou toda ${esc(s0)} e não rende taxas enquanto o preço não voltar.`;
    const opcoes = x.dentro ? '' : `<ul class="opcoes">
      <li><b>Esperar o preço voltar.</b> Não custa nada, mas não rende e fica tudo numa moeda só. Faz sentido se você acha que o preço volta para a faixa.</li>
      <li><b>Remanejar.</b> Tira tudo e abre uma faixa nova em volta do preço de hoje. Volta a render, mas a perda de ter virado uma moeda só fica realizada, e há o custo de uma troca (0,05%).</li>
      <li><b>Tirar tudo.</b> As moedas voltam para a carteira como estão agora. Para de render e para de correr o risco da pool.</li></ul>`;
    const leitura = E.soLeitura ? 'disabled' : '', R = x.res && Number.isFinite(x.res.posto) ? x.res : null;
    return `<article class="posicao" data-id="${x.id}">
      <div class="cab"><h3>${esc(s0)} com ${esc(s1)}, taxa ${fmt(x.fee / 10000, 2)}%</h3><span class="suave peq">posição nº ${x.id}${x.exemplo ? ', exemplo de outra carteira' : ''}</span></div>
      <p>${estado}</p>
      ${x.L > 0n ? regua(x) : ''}
      <div class="linha"><span>Valor agora</span><b>${usd(v)} <span class="suave">(${brl(v * E.usdBrl)})</span></b></div>
      ${R ? `<div class="linha"><span>Taxas ganhas</span><b>${usd(R.taxas)} <span class="suave">(${usd(R.porDia)} por dia)</span></b></div>
      <div class="linha"><span>Resultado</span><b class="${R.resultado >= 0 ? 'ok' : 'alerta'}">${sinal(R.resultado)} (${(R.roi >= 0 ? '+' : '−') + fmt(Math.abs(R.roi) * 100, 1)}%)</b></div>
      <div class="linha"><span>Contra só guardar as moedas</span><b class="${R.total - R.guardado >= 0 ? 'ok' : 'alerta'}">${sinal(R.total - R.guardado)}</b></div>`
        : `<div class="linha"><span>Taxas para coletar</span><b>${usd(vt)}</b></div>`}
      ${expl('pos' + x.id, 'Ver a conta inteira', `
        <div class="linha"><span>Na posição</span><b>${fmtQ(x.a0)} ${esc(s0)} e ${fmtQ(x.a1)} ${esc(s1)}</b></div>
        <div class="linha"><span>Taxas para coletar</span><b>${fmtQ(x.taxa0)} ${esc(s0)} e ${fmtQ(x.taxa1)} ${esc(s1)} <span class="suave">(${usd(vt)})</span></b></div>
        ${balanco(x.res)}`)}
      ${opcoes}
      <div class="acoes">
        <button data-acao="coletar" ${leitura || !(vt > 0.01) ? 'disabled' : ''}>Coletar taxas</button>
        <button data-acao="remanejar" ${leitura || x.L === 0n ? 'disabled' : ''}>Remanejar</button>
        <button data-acao="tirar" ${leitura || x.L === 0n ? 'disabled' : ''}>Tirar tudo</button>
      </div>
      <div class="fluxo"></div>
    </article>`;
  }).join('') + desenharFechadas();
  posicionar(el);
}
// o saldo fica embaixo de cada campo, para saber quanto pôr de cada lado
function livres() {
  if (!E.saldo) return null;
  const eth = deUnidade(E.saldo.eth, 18), weth = deUnidade(E.saldo.weth, 18), usdc = deUnidade(E.saldo.usdc, 6);
  return { eth, weth, usdc, ethUsavel: Math.max(0, eth - RESERVA_ETH) + weth };
}
// quanto está livre na Base, em dólar (o ETH já sem a reserva para as taxas da rede)
function livreUsd() { const L = livres(); return L ? { L, eth: L.ethUsavel * E.eth, usdc: L.usdc, total: L.ethUsavel * E.eth + L.usdc } : null; }
const patrimonio = () => E.tudo ? E.tudo.redes.reduce((a, r) => a + r.moedas.reduce((b, x) => b + (x.v || 0), 0), 0) : NaN;
const pct = (a, b) => b > 0 ? fmt(a / b * 100, a / b < 0.1 ? 1 : 0) + '%' : '';
function desenharSaldos() { // o campo do aporte, os atalhos e o quadro com os dois lados
  const F = livreUsd(), c = $('qAporte');
  document.querySelectorAll('[data-pct]').forEach(b => b.disabled = !F);
  if (F && !c.dataset.mexido) c.value = fmt(Math.floor(F.total * 100) / 100, 2);
  const el = $('aporte'), V = lerNum(c.value), d = divisao();
  if (!d) { el.innerHTML = ''; return; }
  const pl = planejar(), ladoE = pl ? pl.eth2 * pl.P : V * (1 - d.frac), ladoU = pl ? pl.usdc2 : V * d.frac;
  const pat = patrimonio(), passa = F && V > F.total + 0.01;
  const troca = pl && pl.troca ? (pl.troca.de === 'USDC' ? `Antes, o app troca ${usd(pl.troca.q)} de USDC por ETH para chegar nessa divisão.` : `Antes, o app troca ${usd(pl.troca.q * pl.P)} de ETH (${fmtQ(pl.troca.q)} ETH) por USDC para chegar nessa divisão.`) : F && V > 0 ? 'Você já tem cada lado na medida: não precisa trocar nada.' : '';
  el.innerHTML = `
    ${F ? `<p class="peq">${V > 0 ? `${usd(V)} é <b>${pct(V, F.total)}</b> do que está livre na Base (${usd(F.total)})${Number.isFinite(pat) ? ` e <b>${pct(V, pat)}</b> de tudo o que você tem (${usd(pat)})` : ''}.` : `Livre na Base: ${usd(F.total)}.`}</p>` : '<p class="suave peq">Conecte a carteira para ver quanto isso é do seu patrimônio. Sem ela, o quadro mostra só a divisão.</p>'}
    ${passa ? `<p class="alerta peq">Passa do que está livre na Base (${usd(F.total)}). O app usa no máximo isso.</p>` : ''}
    <div class="dois lados">
      <div class="lado"><p class="rot">Lado ETH</p><b>${usd(ladoE)}</b><span class="suave peq">${fmtQ(ladoE / E.eth)} ETH, ${fmt((1 - d.frac) * 100, 0)}% da posição${F ? `<br>Você tem livre: ${usd(F.eth)}` : ''}</span></div>
      <div class="lado"><p class="rot">Lado USDC</p><b>${usd(ladoU)}</b><span class="suave peq">${fmt(ladoU, 2)} USDC, ${fmt(d.frac * 100, 0)}% da posição${F ? `<br>Você tem livre: ${usd(F.usdc)}` : ''}</span></div>
    </div>
    ${troca ? `<p class="suave peq">${troca}</p>` : ''}
    ${expl('divisao', 'Por que essa divisão', '<p class="suave peq">A divisão depende de onde o preço está dentro da faixa: perto do piso, a posição pede mais ETH; perto do teto, mais USDC. O app usa primeiro o que você já tem de cada lado e só troca a diferença.</p>')}`;
}

// cada faixa já traz os seus números: rende por dia, dias dentro e perda na beirada
function desenharFaixas(V) {
  const fee = +document.querySelector('input[name=pool]:checked').value, p = E.pools[fee] ? E.pools[fee].preco : E.eth;
  const atual = (document.querySelector('input[name=faixa]:checked') || {}).value || 'media';
  const conta = E.pools[fee] && E.rend;
  if (!E.livre && p) E.livre = { pa: p * 0.88, pb: p * 1.12 };
  const sua = E.livre ? [{ id: 'livre', nome: 'Sua faixa', livre: true, pa: E.livre.pa, pb: E.livre.pb }] : [];
  if (V === undefined) { const pl = planejar(); V = pl && pl.V >= 5 ? pl.V : 100; }
  $('escolhaFaixa').innerHTML = (conta ? '<div class="fx-cab"><span>Faixa</span><span>Rende por dia</span><span>Dias dentro</span><span>Perda na beirada</span></div>' : '') +
    FAIXAS.concat(sua).map(f => {
      const c = conta ? compararFaixa(fee, f, V) : null;
      const pa = c ? c.pa : beiradas(f, p)[0], pb = c ? c.pb : beiradas(f, p)[1];
      const titulo = f.livre ? `Sua faixa, −${fmt((1 - pa / p) * 100, 0)}% e +${fmt((pb / p - 1) * 100, 0)}%` : `${f.nome}, ${fmt(f.r * 100, 0)}%`;
      const nums = c ? `<span class="n" data-r="Rende por dia">${usd(c.porDia)}</span><span class="n" data-r="Dias dentro">${Number.isFinite(c.dentro) ? `${c.dentro} de ${c.nDias}` : '—'}</span><span class="n" data-r="Perda na beirada">${usd(c.perda)}</span>` : '';
      return `<label><input type="radio" name="faixa" value="${f.id}" ${f.id === atual ? 'checked' : ''}><span class="fx"><span><b>${titulo}</b><small>${p ? `US$ ${fmt(pa, 0)} a ${fmt(pb, 0)}` : ''}</small></span>${nums}</span></label>`;
    }).join('');
}

// ---------- comparar as faixas, em palavras simples ----------
function compararFaixa(fee, f, V) {
  const pool = E.pools[fee], P = pool.preco, ln = Math.log(1.0001);
  const [ba, bb] = beiradas(f, P), lo = ba / P, hi = bb / P;
  const tl = Math.floor(Math.log(ba / 1e12) / ln / pool.espaco) * pool.espaco;
  const tu = Math.ceil(Math.log(bb / 1e12) / ln / pool.espaco) * pool.espaco;
  const sp = pool.sp, sa = 1.0001 ** (tl / 2), sb = 1.0001 ** (tu / 2);
  const e1 = (sb - sp) / (sp * sb) / 1e18, u1 = (sp - sa) / 1e6; // ETH e USDC de uma unidade de liquidez
  const L = V / (e1 * P + u1);
  const pa = 1.0001 ** tl * 1e12, pb = 1.0001 ** tu * 1e12;
  // no piso vira tudo ETH, no teto tudo USDC: quanto fica atrás de ter guardado as moedas, no pior dos dois lados
  const noPiso = L * (sb - sa) / (sa * sb) / 1e18 * pa, guardadoPiso = L * e1 * pa + L * u1;
  const noTeto = L * (sb - sa) / 1e6, guardadoTeto = L * e1 * pb + L * u1;
  const perda = Math.max(guardadoPiso - noPiso, guardadoTeto - noTeto);
  const dentro = E.velas ? E.velas.dias.filter(d => d.min >= d.abre * lo && d.max <= d.abre * hi).length : NaN;
  return { L, sa, sb, e1, u1, P, V, pa, pb, porDia: E.rend ? L * E.rend.r[fee] : NaN, porDia30: E.rend && E.rend.r30[fee] ? L * E.rend.r30[fee] : NaN,
    perda, dentro, nDias: E.velas ? E.velas.dias.length : 0, fracUsdc: L * u1 / V };
}
function desenharComparacao(pl) {
  const fee = +document.querySelector('input[name=pool]:checked').value;
  if (!E.pools[fee] || !E.rend) { $('comoLer').innerHTML = ''; desenharFaixas(100); return; }
  const meu = pl && pl.V >= 5, V = meu ? pl.V : 100;
  desenharFaixas(V);
  const c7 = compararFaixa(fee, FAIXAS[1], V);
  const mes = Number.isFinite(c7.porDia30) && c7.porDia > 0 ? c7.porDia30 / c7.porDia - 1 : NaN;
  const trocaTxt = meu && pl.troca && pl.troca.de === 'ETH' && pl.eth > 0
    ? `<li>Para a faixa marcada, o app troca cerca de <b>${fmt(pl.troca.q / pl.eth * 100, 0)}% do seu ETH por USDC</b> antes de abrir, porque a posição precisa das duas moedas. Na prática, você fica com menos ETH: se ele subir, você ganha menos do que ganharia só guardando.</li>` : '';
  $('comoLer').innerHTML = expl('comoLer', 'Como ler esses números', `
    <p class="peq suave">Contas ${meu ? `para os ${usd(V)} do aporte` : 'para cada US$ 100 colocados'}, na pool de ${fee === 500 ? '0,05%' : '0,3%'}. Números do passado, não promessa.</p>
    <ul class="peq leitura">
      <li><b>Faixa</b> são os preços do ETH entre os quais a posição trabalha. Faixa estreita concentra o dinheiro: rende mais por dia, mas o preço sai dela mais fácil, e fora dela não rende nada.</li>
      <li><b>Rende por dia</b> é o que a pool pagou nos últimos 7 dias, só enquanto o preço ficasse dentro.</li>
      <li><b>Dias dentro</b> conta em quantos dos últimos ${E.velas ? E.velas.dias.length : 30} dias o ETH passou o dia inteiro dentro de uma faixa assim: se o número é baixo, o mais provável é a posição parar de render antes de o dia acabar.</li>
      <li><b>Perda na beirada</b> é quanto você fica atrás de ter só guardado se o preço chegar na beirada: a posição vira toda ETH (se caiu) ou toda USDC (se subiu), e isso vale menos do que as moedas que você tinha antes. As taxas precisam cobrir isso para valer a pena.</li>
      ${E.velas ? `<li>O preço do ETH mexeu, em média, <b>${fmt(E.velas.mexeDia * 100, 1)}% por dia</b> nos últimos 90 dias. Na faixa média, isso dá cerca de <b>${usd(E.velas.mexeDia * V * (1 - c7.fracUsdc))} para cima ou para baixo num dia</b> só pelo preço, contra ${usd(c7.porDia)} de taxas.</li>` : ''}
      ${Number.isFinite(mes) ? `<li>Os últimos 7 dias pagaram ${mes < 0 ? 'mais' : 'menos'} que o normal: na média dos últimos ${fmt(E.rend.dias30, 0)} dias, as taxas foram <b>${fmt(Math.abs(mes) * 100, 0)}% ${mes < 0 ? 'menores' : 'maiores'}</b> do que as mostradas aqui.</li>` : ''}
      ${trocaTxt}
    </ul><p class="suave peq">A escolha da faixa e de quanto colocar é sua.</p>`);
}

// ---------- escolher a faixa no gráfico ----------
const LIM_FAIXA = 0.4; // o gráfico vai de 40% abaixo a 40% acima do preço de agora
function dominioFaixa(P, vals) {
  let lo = Math.min(P * (1 - LIM_FAIXA), ...vals), hi = Math.max(P * (1 + LIM_FAIXA), ...vals);
  return [lo, hi];
}
function marcarSua(pa, pb) {
  const fee = +document.querySelector('input[name=pool]:checked').value, P = E.pools[fee] ? E.pools[fee].preco : E.eth;
  if (!P) return;
  E.livre = { pa: Math.min(Math.max(pa, P * (1 - LIM_FAIXA)), P * 0.995), pb: Math.max(Math.min(pb, P * (1 + LIM_FAIXA)), P * 1.005) };
  let r = document.querySelector('input[name=faixa][value=livre]');
  if (!r) { desenharFaixas(); r = document.querySelector('input[name=faixa][value=livre]'); }
  if (r) r.checked = true;
}
function desenharGrafFaixa() {
  const svg = $('grafFaixa'); if (!svg || !E.velas || !E.eth) return;
  const fee = +document.querySelector('input[name=pool]:checked').value, f = faixaAtual();
  const P = E.pools[fee] ? E.pools[fee].preco : E.eth, c = E.pools[fee] ? compararFaixa(fee, f, 100) : null;
  const [ba, bb] = beiradas(f, P), pa = E.arraste ? ba : (c ? c.pa : ba), pb = E.arraste ? bb : (c ? c.pb : bb);
  const dias = E.velas.dias, vals = dias.map(d => d.fecha).concat([E.eth]);
  const W = Math.max(svg.clientWidth || 520, 240), H = 240, dir = 92, base = 20;
  const [lo, hi] = dominioFaixa(P, vals);
  const x = i => i * (W - dir) / (vals.length - 1), y = v => 8 + (hi - v) / (hi - lo) * (H - base - 16);
  E.grafFaixa = { lo, hi, H, base, P };
  const pct = v => (v >= P ? '+' : '−') + fmt(Math.abs(v / P - 1) * 100, 1) + '%';
  const dataTxt = t => new Date(t * 1000).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
  const linha = (v, nome) => `<line class="beirada" x1="0" x2="${W - dir + 4}" y1="${y(v)}" y2="${y(v)}"/>
    <circle class="pega" cx="${W - dir + 4}" cy="${y(v)}" r="7"/>
    <text class="forte" x="${W - dir + 16}" y="${ty(v, nome)}">${nome} ${fmt(v, 0)}</text><text x="${W - dir + 16}" y="${ty(v, nome) + 14}">${pct(v)}</text>`;
  const ty = (v, nome) => nome === 'Teto' ? Math.max(12, y(v) - 24) : Math.min(H - base - 18, y(v) + 16); // teto escrito acima da linha, piso abaixo
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = `<rect class="banda-g" x="0" y="${y(pb)}" width="${W - dir + 4}" height="${y(pa) - y(pb)}"/>
    <line class="agora" x1="0" x2="${W - dir + 4}" y1="${y(P)}" y2="${y(P)}"/>
    <polyline class="linha-g" points="${vals.map((v, i) => x(i).toFixed(1) + ',' + y(v).toFixed(1)).join(' ')}"/>
    <circle class="ponto" cx="${x(vals.length - 1)}" cy="${y(E.eth)}" r="4"/>
    ${linha(pb, 'Teto')}${linha(pa, 'Piso')}
    ${y(pa) - y(P) > 16 && y(P) - y(pb) > 16 ? `<text x="${W - dir + 16}" y="${y(P) + 4}">agora ${fmt(P, 0)}</text>` : ''}
    <text x="0" y="${H - 4}">${dataTxt(dias[0].t)}</text><text x="${W - dir}" y="${H - 4}" text-anchor="end">hoje</text>`;
  for (const [id, v] of [['lPiso', pa], ['lTeto', pb]]) if (document.activeElement !== $(id)) $(id).value = fmt(v, 2);
  // onde o preço está dentro da faixa
  const caminho = (P - pa) / (pb - pa);
  $('ondeEsta').innerHTML = regua({ pa, pb, p: P, dentro: true }) +
    `<p class="onde">Sai da faixa se <b>cair ${fmt((1 - pa / P) * 100, 1)}%</b> ou <b>subir ${fmt((pb / P - 1) * 100, 1)}%</b>.${caminho < 0.25 ? ' Está perto do piso.' : caminho > 0.75 ? ' Está perto do teto.' : ''}</p>`;
  posicionar($('ondeEsta'));
}
function yParaPreco(ev) {
  const svg = $('grafFaixa'), g = E.grafFaixa, r = svg.getBoundingClientRect();
  const py = (ev.clientY - r.top) * g.H / r.height;
  return g.hi - (py - 8) / (g.H - g.base - 16) * (g.hi - g.lo);
}
function ligarGrafFaixa() {
  const svg = $('grafFaixa'); if (!svg) return;
  let quadro = 0;
  svg.addEventListener('pointerdown', ev => {
    if (!E.grafFaixa) return;
    const f = faixaAtual(), [pa, pb] = beiradas(f, E.grafFaixa.P), v = yParaPreco(ev);
    E.arraste = Math.abs(v - pa) <= Math.abs(v - pb) ? 'pa' : 'pb'; // pega a linha mais perto do dedo
    marcarSua(pa, pb);
    svg.setPointerCapture(ev.pointerId); mover(ev); ev.preventDefault();
  });
  const mover = ev => {
    if (!E.arraste) return;
    const v = yParaPreco(ev), [pa, pb] = [E.livre.pa, E.livre.pb];
    if (E.arraste === 'pa') marcarSua(v, pb); else marcarSua(pa, v);
    cancelAnimationFrame(quadro); quadro = requestAnimationFrame(desenharGrafFaixa);
  };
  svg.addEventListener('pointermove', mover);
  const soltar = () => { if (!E.arraste) return; E.arraste = null; desenharPlano(); desenharGrafico(); };
  svg.addEventListener('pointerup', soltar); svg.addEventListener('pointercancel', soltar);
  for (const id of ['lPiso', 'lTeto']) $(id).addEventListener('change', () => {
    const preco = s => { s = String(s || '').trim().replace(/^US\$\s*/, ''); return /^\d{1,3}(\.\d{3})+$/.test(s) ? +s.replace(/\./g, '') : lerNum(s); }; // 1.400 é mil e quatrocentos
    const a = preco($('lPiso').value), b = preco($('lTeto').value);
    if (a > 0 && b > a) { marcarSua(a, b); desenharPlano(); desenharGrafico(); }
  });
}

// ---------- perda impermanente da faixa marcada ----------
// quanto a posição fica atrás de só ter guardado as moedas se o ETH for a outro preço, e quantos dias de taxa cobrem isso
function valorPosicao(c, p) {
  const s = Math.min(Math.max(Math.sqrt(p / 1e12), c.sa), c.sb);
  const eth = c.L * (c.sb - s) / (s * c.sb) / 1e18, usdc = c.L * (s - c.sa) / 1e6;
  return eth * p + usdc;
}
function desenharIL() {
  const el = $('riscoIL'); if (!el) return;
  const fee = +document.querySelector('input[name=pool]:checked').value;
  if (!E.pools[fee]) { el.innerHTML = ''; return; }
  const pl = planejar(), V = pl && pl.V >= 5 ? pl.V : 100, c = compararFaixa(fee, faixaAtual(), V), P = c.P;
  const pontos = [
    [c.pa * 0.9, '10% abaixo do piso'], [c.pa, 'no piso'], [(P + c.pa) / 2, 'no meio até o piso'],
    [P, 'como hoje'], [(P + c.pb) / 2, 'no meio até o teto'], [c.pb, 'no teto'], [c.pb * 1.1, '10% acima do teto']];
  const linhas = pontos.map(([p, nome]) => {
    const pos = valorPosicao(c, p), guardado = c.L * c.e1 * p + c.L * c.u1, perda = guardado - pos;
    const dias = Number.isFinite(c.porDia) && c.porDia > 0 ? perda / c.porDia : NaN;
    const hoje = Math.abs(p - P) < 1e-9;
    return `<tr${hoje ? ' class="hoje"' : ''}><td>${fmt(p, 2)}<small>${nome}, ${p >= P ? '+' : '−'}${fmt(Math.abs(p / P - 1) * 100, 1)}%</small></td>
      <td>${fmt(pos, 2)}</td><td>${fmt(guardado, 2)}</td>
      <td>${hoje ? '—' : `<span class="${perda > 0.005 ? 'alerta' : ''}">−${fmt(Math.max(perda, 0), 2)}</span><small>${fmt(perda / guardado * 100, 1)}%${Number.isFinite(dias) ? `, ${fmt(dias, dias < 10 ? 1 : 0)} dias de taxa` : ''}</small>`}</td></tr>`;
  }).join('');
  el.innerHTML = expl('il', 'Perda impermanente em cada preço', `<div class="il">
    <p class="peq suave">Para ${pl && pl.V >= 5 ? `os ${usd(V)} do aporte` : 'cada US$ 100 colocados'} nesta faixa. É quanto a posição fica atrás de você só ter guardado as moedas, se o ETH for a cada preço. Some se o preço voltar para o de hoje; vira perda de verdade se você tirar a posição com o preço longe. "Dias de taxa" é quantos dias rendendo dentro da faixa, pela média dos últimos 7 dias, pagam essa perda.</p>
    <table><thead><tr><th>Se o ETH for a (US$)</th><th>A posição vale (US$)</th><th>Guardado valeria (US$)</th><th>Perda (US$)</th></tr></thead><tbody>${linhas}</tbody></table>
    <p class="peq suave">Fora da faixa a posição fica parada numa moeda só: abaixo do piso, toda em ETH, e a perda continua crescendo enquanto cai; acima do teto, toda em USDC, e você deixa de ganhar com a alta. Faixa mais estreita rende mais por dia, mas a mesma queda dá mais perda.</p></div>`);
}

// ---------- o que esperar: rendimento da faixa, custo de entrar e de remanejar ----------
const CUSTO_REDE = 0.02; // uma abertura custou cerca de US$ 0,006 de rede na Base (medido em 02/12/2026); US$ 0,02 cobre com folga
const valorDoAporte = pl => pl && pl.V >= 5 ? pl.V : (lerNum($('qAporte').value) >= 5 ? lerNum($('qAporte').value) : 100);
function desenharEsperar(pl) {
  const el = $('esperar'); if (!el) return;
  const fee = +document.querySelector('input[name=pool]:checked').value;
  if (!E.pools[fee] || !E.rend || !divisao()) { el.innerHTML = ''; return; }
  const V = valorDoAporte(pl), c = compararFaixa(fee, faixaAtual(), V), taxaTroca = fee / 1e6 + 0.0005;
  // abrir: a troca (se houver) paga a taxa da pool e cerca de 0,05% de diferença de preço, mais a rede
  const trocado = pl ? (pl.troca ? (pl.troca.de === 'USDC' ? pl.troca.q : pl.troca.q * pl.P) : 0) : V * Math.max(c.fracUsdc, 1 - c.fracUsdc);
  const abrir = trocado * taxaTroca + CUSTO_REDE;
  // sair pela beirada e abrir de novo em volta do preço novo: a perda contra guardar vira definitiva e metade é trocada outra vez
  const remanejar = c.perda + V * 0.5 * taxaTroca + CUSTO_REDE, dias = c.porDia > 0 ? remanejar / c.porDia : NaN;
  const mes = Number.isFinite(c.porDia30) ? ` <span class="suave">(${usd(c.porDia30)} na média de ${fmt(E.rend.dias30, 0)} dias)</span>` : '';
  el.innerHTML = `<div class="nota-bloco"><h3>O que esperar com ${usd(V)}</h3>
    <div class="linha"><span>Rende por dia, enquanto dentro</span><b>${usd(c.porDia)}${mes}</b></div>
    <div class="linha"><span>Custo de abrir</span><b>${pl ? '' : 'até '}${usd(abrir)}</b></div>
    <div class="linha"><span>Sair pela beirada e remanejar</span><b><span class="alerta">−${usd(remanejar)}</span> <span class="suave">(${Number.isFinite(dias) ? fmt(dias, dias < 10 ? 1 : 0) + ' dias de taxa' : '—'})</span></b></div>
    ${expl('esperar', 'Explicar esses números', `<ul class="peq leitura suave">
      <li><b>Rende por dia</b>: o que a pool pagou, nos últimos 7 dias, para cada unidade de dinheiro que estava trabalhando no preço do momento, vezes o tamanho da sua posição nessa faixa. Vale só enquanto o preço ficar dentro; fora, é zero. Equivale a ${fmt(c.porDia * 365 / V * 100, 0)}% ao ano se o preço nunca saísse, o que não acontece.</li>
      <li><b>Custo de abrir</b>: a troca para chegar na divisão da faixa paga a taxa da pool (${fmt(fee / 1e4, 2)}%) e cerca de 0,05% de diferença de preço, mais uns centavos de rede.${pl ? '' : ' Sem a carteira conectada, a conta supõe o pior caso: tudo numa moeda só.'}</li>
      <li><b>Sair pela beirada e remanejar</b>: se o preço bater no piso ou no teto e você abrir uma faixa nova em volta dele, a diferença para quem só guardou as moedas (${usd(c.perda)}) deixa de ser passageira, e metade da posição é trocada de novo. "Dias de taxa" é quanto tempo rendendo dentro da faixa paga isso. Se a faixa costuma durar menos que esses dias, remanejar sempre dá prejuízo.</li>
    </ul>`)}</div>`;
}

// ---------- teste no passado: preço hora a hora e taxas da pool nos últimos 30 dias ----------
const BLOCOS_6H = 108000, JANELAS = 120; // a Base faz um bloco a cada 0,2 s; contador de taxas lido de 6 em 6 horas, 30 dias
async function loteEm(ch, tam) { // [[para, dados, bloco], ...], em partes grandes e duas de cada vez
  const out = new Array(ch.length), inicios = [];
  for (let i = 0; i < ch.length; i += tam) inicios.push(i);
  const uma = async ini => {
    const r = await postar(ch.slice(ini, ini + tam).map((c, j) => ({ jsonrpc: '2.0', id: j, method: 'eth_call', params: [{ to: c[0], data: c[1] }, c[2]] })));
    if (!Array.isArray(r)) throw new Error('resposta inesperada da rede');
    for (const x of r) { if (x.error) throw new Error(x.error.message); out[ini + x.id] = x.result; }
  };
  for (const ini of inicios) { // uma parte por vez; se o nó público pedir calma (limite por segundo), espera e repete
    for (let vez = 0; ; vez++) {
      try { await uma(ini); break; } catch (e) { if (vez >= 4) throw e; await new Promise(ok => setTimeout(ok, 1500 * (vez + 1))); }
    }
    await new Promise(ok => setTimeout(ok, 1100)); // o nó de reserva aceita 25 chamadas por segundo
  }
  return out;
}
async function lerTeste() {
  const fee = +document.querySelector('input[name=pool]:checked').value, pool = E.pools[fee];
  if (!pool) return;
  const ja = E.teste[fee];
  if (ja && (ja.lendo || Date.now() - ja.quando < 3600e3)) return;
  try { const g = JSON.parse(sessionStorage.getItem('teste' + fee)); // já lido nesta aba há menos de uma hora
    if (g && Date.now() - g.quando < 3600e3 && g.pts.length > 600) { E.teste[fee] = g; desenharTeste(); return; } } catch (e) { /* sem guardado */ }
  E.teste[fee] = { lendo: true, quando: 0, pts: ja ? ja.pts : null };
  desenharTeste();
  try {
    // preço de hora em hora pela Coinbase (três leituras de 10 dias)
    const agora = Math.floor(Date.now() / 1000), velas = new Map();
    for (let k = 0; k < 3; k++) {
      const fim = agora - k * 864000, v = await (await fetch(`https://api.exchange.coinbase.com/products/ETH-USD/candles?granularity=3600&start=${isoDia((fim - 864000) * 1000)}&end=${isoDia(fim * 1000)}`)).json();
      if (!Array.isArray(v)) throw new Error('sem preços');
      for (const x of v) if (+x[5] > 0) velas.set(x[0], +x[4]);
    }
    const horas = [...velas].sort((a, b) => a[0] - b[0]);
    // taxas: o contador da própria pool, de 6 em 6 horas
    const topo = Number(BigInt(await rpc('eth_blockNumber', []))), ch = [];
    const hora = async b => Number(BigInt((await rpc('eth_getBlockByNumber', ['0x' + b.toString(16), false])).timestamp));
    const tFim = await hora(topo), tIni = await hora(topo - JANELAS * BLOCOS_6H);
    for (let i = JANELAS; i >= 0; i--) { const b = '0x' + (topo - i * BLOCOS_6H).toString(16); ch.push([pool.end, '0xf3058399', b], [pool.end, '0x46141319', b]); }
    const res = await loteEm(ch, 24), dif = (a, b) => { let x = b - a; if (x < 0n) x += 1n << 256n; return Number(x) / 2 ** 128; };
    const g = k => [uint(palavras(res[k * 2])[0]), uint(palavras(res[k * 2 + 1])[0])], g0 = g(0);
    const cont = Array.from({ length: JANELAS + 1 }, (_, k) => ({ t: tIni + (tFim - tIni) * k / JANELAS, a: dif(g0[0], g(k)[0]), b: dif(g0[1], g(k)[1]) }));
    // um ponto por hora: preço da hora e o contador repartido por igual dentro de cada janela de 6 horas
    const pts = []; let iv = 0, ic = 0;
    for (let t = tIni; t <= tFim; t += 3600) {
      while (iv + 1 < horas.length && horas[iv + 1][0] <= t) iv++;
      while (ic + 2 < cont.length && cont[ic + 1].t <= t) ic++;
      const c0 = cont[ic], c1 = cont[ic + 1], f = Math.min(1, Math.max(0, (t - c0.t) / (c1.t - c0.t)));
      pts.push({ p: horas[iv][1], g0: c0.a + (c1.a - c0.a) * f, g1: c0.b + (c1.b - c0.b) * f });
    }
    const u = cont[cont.length - 1]; pts.push({ p: pool.preco, g0: u.a, g1: u.b }); // o último ponto é agora
    E.teste[fee] = { quando: Date.now(), pts };
    try { sessionStorage.setItem('teste' + fee, JSON.stringify(E.teste[fee])); } catch (e) { /* sem espaço, lê de novo na próxima */ }
  } catch (e) { E.teste[fee] = { quando: Date.now() - 3300e3, erro: true, pts: null }; } // tenta de novo em 5 minutos
  desenharTeste();
}
// a faixa marcada, com a mesma distância em porcentagem, aberta em volta do preço do primeiro ponto
function simular(fee, f, V, pts, remaneja) {
  const pool = E.pools[fee], ln = Math.log(1.0001), [ba, bb] = beiradas(f, pool.preco), lo = ba / pool.preco, hi = bb / pool.preco;
  const abrir = (p, valor) => {
    const tl = Math.floor(Math.log(p * lo / 1e12) / ln / pool.espaco) * pool.espaco, tu = Math.ceil(Math.log(p * hi / 1e12) / ln / pool.espaco) * pool.espaco;
    const s = Math.sqrt(p / 1e12), sa = 1.0001 ** (tl / 2), sb = 1.0001 ** (tu / 2);
    const e1 = (sb - s) / (s * sb) / 1e18, u1 = (s - sa) / 1e6, L = valor / (e1 * p + u1);
    return { sa, sb, L, pa: 1.0001 ** tl * 1e12, pb: 1.0001 ** tu * 1e12, eth: L * e1, usdc: L * u1 };
  };
  const vale = (o, p) => { const s = Math.min(Math.max(Math.sqrt(p / 1e12), o.sa), o.sb); return o.L * (o.sb - s) / (s * o.sb) / 1e18 * p + o.L * (s - o.sa) / 1e6; };
  let pos = abrir(pts[0].p, V), taxas = 0, dentro = 0, rem = 0;
  const ini = pos;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1], ia = a.p > pos.pa && a.p < pos.pb, ib = b.p > pos.pa && b.p < pos.pb, fr = ia && ib ? 1 : ia || ib ? 0.5 : 0;
    taxas += pos.L * ((b.g0 - a.g0) / 1e18 * (a.p + b.p) / 2 + (b.g1 - a.g1) / 1e6) * fr; dentro += fr;
    if (remaneja && !ib && i + 2 < pts.length) { const v = vale(pos, b.p), c = v * 0.5 * (fee / 1e6 + 0.0005) + CUSTO_REDE; rem++; pos = abrir(b.p, v - c); }
  }
  const fim = pts[pts.length - 1].p, final = vale(pos, fim);
  return { dentro: dentro / (pts.length - 1), taxas, total: final + taxas, guardado: ini.eth * fim + ini.usdc, rem, p0: pts[0].p, fim };
}
function desenharTeste() {
  const el = $('teste'); if (!el) return;
  const fee = +document.querySelector('input[name=pool]:checked').value, t = E.teste[fee];
  if (!E.pools[fee] || !divisao()) { el.innerHTML = ''; return; }
  const cab = `<div class="cot-cab"><h3>Se tivesse aberto esta faixa</h3><div class="periodos" role="group" aria-label="Há quanto tempo">
    <button type="button" class="mini" data-teste="7" aria-pressed="${E.testeDias === 7}">há 7 dias</button><button type="button" class="mini" data-teste="30" aria-pressed="${E.testeDias === 30}">há 30 dias</button></div></div>`;
  if (!t || !t.pts) { el.innerHTML = `<div class="nota-bloco teste">${cab}<p class="suave peq">${t && t.erro ? 'Não consegui ler o histórico da pool agora. Tento de novo em 5 minutos.' : 'Lendo o histórico da pool nos últimos 30 dias…'}</p></div>`; return; }
  const V = valorDoAporte(planejar()), f = faixaAtual(), pts = t.pts.slice(-(E.testeDias * 24 + 1));
  const a = simular(fee, f, V, pts, false), b = simular(fee, f, V, pts, true);
  const pc = v => (v >= 0 ? '+' : '−') + fmt(Math.abs(v) * 100, 1) + '%';
  const linha = (nome, r) => `<tr><td>${nome}</td><td>${fmt(r.dentro * 100, 0)}%</td><td>${fmt(r.taxas, 2)}</td>
    <td>${fmt(r.total, 2)}<small class="${r.total >= V ? 'ok' : 'alerta'}">${pc(r.total / V - 1)}</small></td>
    <td><span class="${r.total - r.guardado >= 0 ? 'ok' : 'alerta'}">${sinal(r.total - r.guardado).replace('US$ ', '')}</span></td></tr>`;
  el.innerHTML = `<div class="nota-bloco teste">${cab}
    <p class="peq">Com ${usd(V)}. O ETH foi de ${usd(a.p0)} a ${usd(a.fim)} (<span class="${a.fim >= a.p0 ? 'ok' : 'alerta'}">${pc(a.fim / a.p0 - 1)}</span>); só guardar as moedas daria ${usd(a.guardado)}.</p>
    <div class="il rolar"><table><thead><tr><th>Em US$</th><th>Rendendo</th><th>Taxas</th><th>Final</th><th>Contra guardar</th></tr></thead><tbody>
    ${linha('Sem mexer', a)}${linha(`Remanejando ao sair<small>${b.rem} ${b.rem === 1 ? 'vez' : 'vezes'}</small>`, b)}</tbody></table></div>
    ${expl('teste', 'Como esse teste é feito', `<ul class="peq leitura suave">
      <li>O app leu o preço do ETH de hora em hora (Coinbase) e o contador de taxas desta pool de 6 em 6 horas, repartido por igual entre as horas. A faixa é a marcada, com a mesma distância em porcentagem, posta em volta do preço de ${E.testeDias} dias atrás.</li>
      <li><b>Rendendo</b>: parte do tempo em que o preço esteve dentro da faixa. A hora em que ele entrou ou saiu conta metade.</li>
      <li><b>Taxas</b>: o que a pool pagou em cada hora dentro da faixa, para uma posição do seu tamanho. Ficam guardadas, sem voltar para a posição.</li>
      <li><b>Remanejando ao sair</b>: a cada leitura em que o preço estava fora, tirava tudo e abria a mesma faixa em volta do preço novo, pagando a troca de metade (taxa da pool mais 0,05%) e US$ 0,02 de rede.</li>
      <li><b>Final</b>: com quanto terminaria, somando as taxas, e a variação sobre o que entrou. <b>Contra guardar</b>: a diferença para as mesmas moedas do começo, paradas na carteira.</li>
      <li>É o passado de um começo só: entrar em outro dia daria outro resultado. É estimativa e não prevê o que vem.</li>
    </ul>`)}</div>`;
}

// ---------- plano de abertura ----------
// quanto da posição a faixa pede em USDC (o resto em ETH), pelo preço de agora
function divisao() {
  const fee = +document.querySelector('input[name=pool]:checked').value;
  const faixa = faixaAtual(), pool = E.pools[fee];
  if (!pool) return null;
  const P = pool.preco, ln = Math.log(1.0001), [ba, bb] = beiradas(faixa, P);
  if (!(ba < P && bb > P)) return null; // o preço precisa estar dentro da faixa para a posição abrir com as duas moedas
  const tl = Math.floor(Math.log(ba / 1e12) / ln / pool.espaco) * pool.espaco;
  const tu = Math.ceil(Math.log(bb / 1e12) / ln / pool.espaco) * pool.espaco;
  const sp = pool.sp, sa = 1.0001 ** (tl / 2), sb = 1.0001 ** (tu / 2);
  const a0h = (sb - sp) / (sp * sb) / 1e18, a1h = (sp - sa) / 1e6;
  return { fee, faixa, pool, P, tl, tu, sp, sa, sb, frac: a1h / (a0h * P + a1h) };
}
function planejar() {
  const d = divisao(); if (!d || !E.saldo) return null;
  const { fee, faixa, P, tl, tu, sp, sa, sb } = d, fracUsdc = d.frac;
  const ethLivre = Math.max(0, deUnidade(E.saldo.eth, 18) - RESERVA_ETH), weth = deUnidade(E.saldo.weth, 18), usdcTem = deUnidade(E.saldo.usdc, 6);
  // do valor em dólar para as moedas: usa o que já existe de cada lado e só troca a diferença
  const Vq = Math.min(lerNum($('qAporte').value), (ethLivre + weth) * P + usdcTem);
  let usdc = Math.min(usdcTem, fracUsdc * Vq), eth = Math.min(ethLivre + weth, (Vq - usdc) / P);
  usdc = Math.min(usdcTem, Vq - eth * P);
  const V = eth * P + usdc, alvoU = fracUsdc * V, dif = usdc - alvoU;
  let troca = null, eth2 = eth, usdc2 = usdc;
  if (dif > 1) { troca = { de: 'USDC', q: dif }; eth2 = eth + dif / P * (1 - fee / 1e6 - 0.0005 - DESLIZE_TROCA); usdc2 = alvoU; }
  else if (dif < -1) { const q = -dif / P; troca = { de: 'ETH', q }; usdc2 = usdc + q * P * (1 - 0.0005 - DESLIZE_TROCA); eth2 = eth - q; }
  const converter = Math.max(0, eth - ethLivre); // WETH que precisa virar ETH
  const Lp = Math.min(eth2 * 1e18 * sp * sb / (sb - sp), usdc2 * 1e6 / (sp - sa));
  const porDia = E.rend && Lp > 0 ? Lp * E.rend.r[fee] : NaN;
  return { fee, faixa, P, tl, tu, eth, usdc, V, troca, eth2, usdc2, converter, porDia, pa: 1.0001 ** tl * 1e12, pb: 1.0001 ** tu * 1e12 };
}
function desenharPlano() {
  const el = $('plano');
  desenharSaldos(); // primeiro: preenche o valor do aporte que o plano lê
  const pl = planejar();
  desenharComparacao(pl); desenharGrafFaixa(); desenharEsperar(pl); desenharTeste(); desenharIL();
  if (!pl) { el.innerHTML = ''; return; }
  if (pl.V < 5) { el.innerHTML = '<p class="aviso">Ponha pelo menos o equivalente a US$ 5 para a posição valer as taxas da rede.</p>'; return; }
  const passos = [];
  if (pl.converter > 0) passos.push(`Converter ${fmtQ(pl.converter)} WETH em ETH.`);
  if (pl.troca && pl.troca.de === 'USDC') { passos.push(`Permitir que o roteador da Uniswap use exatamente ${fmt(pl.troca.q, 2)} USDC.`); passos.push(`Trocar ${fmt(pl.troca.q, 2)} USDC por ETH, para ficar na proporção que a faixa pede.`); }
  if (pl.troca && pl.troca.de === 'ETH') passos.push(`Trocar ${fmtQ(pl.troca.q)} ETH por USDC, para ficar na proporção que a faixa pede.`);
  if (pl.usdc2 > 0) passos.push('Permitir que o gerenciador de posições da Uniswap use exatamente o USDC do depósito.');
  passos.push(`Abrir a posição com cerca de ${fmtQ(pl.eth2)} ETH e ${fmt(pl.usdc2, 2)} USDC.`);
  el.innerHTML = `
    <div class="nota-bloco">
      <p>Abrir com cerca de <b>${usd(pl.V)}</b> (${brl(pl.V * E.usdBrl)}), na faixa de <b>${usd(pl.pa)}</b> a <b>${usd(pl.pb)}</b>.</p>
    </div>
    <details class="ver-passos extra"><summary>Ver os ${passos.length} passos que você vai assinar na MetaMask, um por vez</summary>
    <ol class="passos">${passos.map(p => `<li>${p}</li>`).join('')}</ol></details>
    <div class="acoes"><button class="principal" id="btnAbrir" ${E.soLeitura || !E.conta ? 'disabled' : ''}>Começar a abrir a posição</button></div>
    <div class="fluxo" id="fluxoAbrir"></div>`;
}

// ---------- segurança antes de assinar ----------
// abre o bytes[] de um multicall e devolve cada chamada interna
function itensMulticall(data, comPrazo) {
  const w = data.slice(10), pal = i => w.slice(i * 64, i * 64 + 64);
  const base = Number(uint(pal(comPrazo ? 1 : 0))) / 32, n = Number(uint(pal(base)));
  if (n < 1 || n > 4) throw new Error('Transação com formato inesperado.');
  return Array.from({ length: n }, (_, k) => {
    const ini = base + 1 + Number(uint(pal(base + 1 + k))) / 32, tam = Number(uint(pal(ini)));
    return '0x' + w.slice((ini + 1) * 64, (ini + 1) * 64 + tam * 2);
  });
}
// o que pode ir dentro de cada multicall e em que posição está quem recebe
const INTERNO = {
  [C.NPM.toLowerCase()]: { [S.decreaseLiquidity]: null, [S.collect]: [1], [S.mint]: [9], [S.refundETH]: null },
  [C.ROUTER.toLowerCase()]: { [S.exactInputSingle]: [3], [S.unwrapWETH9]: [1] },
};
function conferirQuemRecebe(item, posicoes, aceitaRoteador) {
  for (const p of posicoes || []) {
    const quem = lc(end(item.slice(10 + p * 64, 10 + p * 64 + 64)));
    if (quem !== lc(E.conta) && !(aceitaRoteador && quem === ESTE_CONTRATO)) throw new Error('A transação mandaria moeda para outro endereço. Recusada.');
  }
}
function validar(tx) {
  if (lc(tx.from) !== lc(E.conta)) throw new Error('A transação não sai da carteira conectada.');
  const permitidos = PERMITIDO[lc(tx.to)];
  if (!permitidos) throw new Error('Contrato fora da lista do app: ' + tx.to);
  const sel = tx.data.slice(0, 10);
  if (!permitidos.includes(sel)) throw new Error('Função não permitida para este contrato.');
  if (sel === S.approve) {
    const quem = '0x' + tx.data.slice(34, 74), quanto = BigInt('0x' + tx.data.slice(74, 138));
    if (!QUEM_PODE_GASTAR.includes(lc(quem))) throw new Error('Permissão para um contrato fora da lista.');
    if (quanto >= MAX128) throw new Error('Permissão ilimitada recusada.');
  }
  if (tx.value > 0n && ![lc(C.NPM), lc(C.ROUTER)].includes(lc(tx.to))) throw new Error('Envio de ETH para contrato não previsto.');
  if (sel === S.collect) conferirQuemRecebe(tx.data, [1]);
  if (sel === S.multicall || sel === S.multicallPrazo) {
    const regras = INTERNO[lc(tx.to)];
    for (const item of itensMulticall(tx.data, sel === S.multicallPrazo)) {
      const s = item.slice(0, 10);
      if (!(s in regras)) throw new Error('A transação tem uma operação fora da lista do app. Recusada.');
      conferirQuemRecebe(item, regras[s], lc(tx.to) === lc(C.ROUTER) && s === S.exactInputSingle);
    }
  }
}
async function conferirPreco(fees) {
  await lerCoinbase(); await lerPools();
  for (const fee of fees || [500, 3000]) {
    const desvio = Math.abs(E.pools[fee].preco / E.eth - 1);
    if (desvio > DESVIO_MAX) throw new Error(`O preço da pool de ${fmt(fee / 10000, 2)}% está ${fmt(desvio * 100, 1)}% longe da Coinbase. Ações bloqueadas até voltar ao normal.`);
  }
}
async function enviar(tx, aoEnviar) {
  validar(tx);
  const rede = await window.ethereum.request({ method: 'eth_chainId' });
  if (rede !== REDE) throw new Error('A MetaMask não está na rede Base. Troque a rede e tente de novo.');
  const valorHex = '0x' + (tx.value || 0n).toString(16);
  try { await rpc('eth_estimateGas', [{ from: tx.from, to: tx.to, data: tx.data, value: valorHex }]); }
  catch (e) { throw new Error('A simulação falhou, nada foi enviado. Motivo: ' + e.message); }
  let hash;
  try { hash = await window.ethereum.request({ method: 'eth_sendTransaction', params: [{ from: tx.from, to: tx.to, data: tx.data, value: valorHex }] }); }
  catch (e) { throw new Error(e && e.code === 4001 ? 'Você recusou na MetaMask. Nada foi enviado.' : 'A MetaMask devolveu um erro: ' + (e.message || e)); }
  aoEnviar && aoEnviar(hash);
  for (let i = 0; i < 90; i++) {
    await new Promise(r => setTimeout(r, 2000));
    const rec = await rpc('eth_getTransactionReceipt', [hash]).catch(() => null);
    if (rec) { if (rec.status === '0x1') return hash; throw new Error('A transação foi registrada, mas falhou na rede. Nada mudou além da taxa da rede.'); }
  }
  throw new Error('A rede está demorando. Confira a transação no Basescan antes de tentar de novo.');
}

// ---------- executor de passos ----------
function rodarPassos(alvo, passos, aoTerminar) {
  let i = 0; E.fluxoAtivo = true;
  const desenhar = (msg, classe) => {
    alvo.innerHTML = `<ol class="passos">${passos.map((p, k) => `<li class="${k < i ? 'feito' : k === i ? 'atual' : ''}"><b>${esc(p.titulo)}</b><br><span class="peq">${esc(p.oque)}</span><br><span class="contrato">Na MetaMask deve aparecer: ${esc(NOME_CONTRATO[lc(p.para)] || p.para)}, ${esc(p.para)}${p.valorTxt ? ', enviando ' + esc(p.valorTxt) : ', sem enviar ETH'}.</span></li>`).join('')}</ol>
      ${msg ? `<p class="${classe || ''}">${msg}</p>` : ''}
      <div class="acoes">${i < passos.length ? `<button class="principal" data-passo>Assinar o passo ${i + 1} de ${passos.length}</button><button data-cancelar>Parar aqui</button>` : ''}</div>`;
    const b = alvo.querySelector('[data-passo]');
    if (b) b.onclick = executar;
    const c = alvo.querySelector('[data-cancelar]');
    if (c) c.onclick = () => { E.fluxoAtivo = false; alvo.innerHTML = '<p class="suave">Parado. Os passos já assinados continuam valendo; nada mais será enviado.</p>'; atualizar(); };
  };
  const executar = async () => {
    const b = alvo.querySelector('[data-passo]'); b.disabled = true; b.textContent = 'Simulando…';
    try {
      await conferirPreco();
      const tx = await passos[i].montar();
      if (tx) await enviar({ from: E.conta, ...tx }, hash => { b.textContent = 'Esperando a rede confirmar…'; });
      i++;
      if (i >= passos.length) { E.fluxoAtivo = false; desenhar('Pronto. Tudo foi confirmado na rede.', 'ok'); aoTerminar && aoTerminar(); await atualizar(); return; }
      desenhar(tx ? 'Passo confirmado na rede.' : 'Este passo não foi necessário.', 'ok');
    } catch (e) { desenhar(esc(e.message), 'alerta'); }
  };
  desenhar();
}
const passoAprovar = (quem, quanto, onde) => ({
  titulo: `Permitir o uso de ${fmt(deUnidade(quanto, 6), 2)} USDC`, oque: `Dá ao ${onde} permissão para usar exatamente esse valor, nem um centavo a mais.`,
  para: C.USDC, montar: async () => { await lerSaldos(); const ja = quem === C.NPM ? E.saldo.aprovNpm : E.saldo.aprovRouter; return ja >= quanto ? null : { to: C.USDC, data: S.approve + h64(quem) + h64(quanto), value: 0n }; }
});

// ---------- ações ----------
function acaoTirar(x, alvo, depois) {
  const passos = [{
    titulo: 'Tirar toda a liquidez e coletar as taxas', oque: `As moedas da posição nº ${x.id} e as taxas voltam para a sua carteira (o ETH volta como WETH).`,
    para: C.NPM, montar: async () => {
      const y = await lerPosicao(x.id);
      const [b0, b1] = quantias(Number(y.L), y.sp, y.tl, y.tu);
      const min0 = BigInt(Math.floor(b0 * (1 - DESLIZE_POSICAO))), min1 = BigInt(Math.floor(b1 * (1 - DESLIZE_POSICAO)));
      const tirar = S.decreaseLiquidity + h64(y.id) + h64(y.L) + h64(min0) + h64(min1) + h64(prazo());
      const coletar = S.collect + h64(y.id) + h64(E.conta) + h64(MAX128) + h64(MAX128);
      return { to: C.NPM, data: multicall([tirar, coletar]), value: 0n };
    }
  }];
  rodarPassos(alvo, passos, depois);
}
function acaoColetar(x, alvo) {
  rodarPassos(alvo, [{ titulo: 'Coletar as taxas', oque: 'As taxas ganhas vão para a sua carteira. A posição continua aberta.', para: C.NPM,
    montar: async () => ({ to: C.NPM, data: S.collect + h64(x.id) + h64(E.conta) + h64(MAX128) + h64(MAX128), value: 0n }) }]);
}
async function cotar(de, para, quanto) {
  const r = await chamar(C.QUOTER, S.quote + h64(de) + h64(para) + h64(quanto) + h64(500) + h64(0));
  return uint(palavras(r)[0]);
}
function acaoAbrir() {
  const pl = planejar(); if (!pl) return;
  const ctx = {};
  const passos = [];
  if (pl.converter > 0) passos.push({ titulo: `Converter ${fmtQ(pl.converter)} WETH em ETH`, oque: 'O WETH vira ETH comum na sua carteira, na proporção de um para um.', para: C.WETH,
    montar: async () => { await lerSaldos(); const q = paraUnidade(pl.converter, 18); return { to: C.WETH, data: S.withdraw + h64(q > E.saldo.weth ? E.saldo.weth : q), value: 0n }; } });
  if (pl.troca && pl.troca.de === 'USDC') {
    const q = paraUnidade(pl.troca.q, 6);
    passos.push(passoAprovar(C.ROUTER, q, 'roteador de trocas da Uniswap'));
    passos.push({ titulo: `Trocar ${fmt(pl.troca.q, 2)} USDC por ETH`, oque: 'Troca na pool de 0,05%, aceitando no máximo 0,5% de variação. O ETH cai direto na sua carteira.', para: C.ROUTER,
      montar: async () => { const sai = await cotar(C.USDC, C.WETH, q), min = sai * 995n / 1000n;
        return { to: C.ROUTER, data: multicallPrazo([S.exactInputSingle + h64(C.USDC) + h64(C.WETH) + h64(500) + h64(ESTE_CONTRATO) + h64(q) + h64(min) + h64(0), S.unwrapWETH9 + h64(min) + h64(E.conta)]), value: 0n }; } });
  }
  if (pl.troca && pl.troca.de === 'ETH') {
    const q = paraUnidade(pl.troca.q, 18);
    passos.push({ titulo: `Trocar ${fmtQ(pl.troca.q)} ETH por USDC`, oque: 'Troca na pool de 0,05%, aceitando no máximo 0,5% de variação. O USDC cai direto na sua carteira.', para: C.ROUTER, valorTxt: fmtQ(pl.troca.q) + ' ETH',
      montar: async () => { const sai = await cotar(C.WETH, C.USDC, q), min = sai * 995n / 1000n;
        return { to: C.ROUTER, data: multicallPrazo([S.exactInputSingle + h64(C.WETH) + h64(C.USDC) + h64(500) + h64(E.conta) + h64(q) + h64(min) + h64(0)]), value: q }; } });
  }
  if (pl.usdc2 > 0) passos.push({ ...passoAprovar(C.NPM, paraUnidade(pl.usdc2, 6), 'gerenciador de posições da Uniswap'),
    montar: async () => { await lerSaldos(); ctx.u = paraUnidade(pl.usdc2, 6); if (ctx.u > E.saldo.usdc) ctx.u = E.saldo.usdc; return E.saldo.aprovNpm >= ctx.u ? null : { to: C.USDC, data: S.approve + h64(C.NPM) + h64(ctx.u), value: 0n }; } });
  passos.push({ titulo: 'Abrir a posição', oque: `Deposita ETH e USDC na faixa de ${usd(pl.pa)} a ${usd(pl.pb)}, aceitando no máximo 1% de variação. A posição fica no seu nome.`, para: C.NPM, valorTxt: 'o ETH do depósito',
    montar: async () => {
      await lerSaldos();
      const pool = E.pools[pl.fee], sp = pool.sp, sa = 1.0001 ** (pl.tl / 2), sb = 1.0001 ** (pl.tu / 2);
      if (!(pool.tick >= pl.tl && pool.tick < pl.tu)) throw new Error('O preço saiu da faixa planejada enquanto você assinava. Recomece o plano.');
      let e = paraUnidade(pl.eth2, 18); const livre = E.saldo.eth - paraUnidade(RESERVA_ETH, 18); if (e > livre) e = livre;
      let u = ctx.u !== undefined ? ctx.u : paraUnidade(pl.usdc2, 6); if (u > E.saldo.usdc) u = E.saldo.usdc;
      if (e <= 0n && u <= 0n) throw new Error('Não há saldo para depositar.');
      const L0 = Number(e) * sp * sb / (sb - sp), L1 = Number(u) / (sp - sa), L = Math.min(L0, L1);
      const [x0, x1] = quantias(L, sp, pl.tl, pl.tu);
      const m0 = BigInt(Math.floor(x0 * (1 - DESLIZE_POSICAO))), m1 = BigInt(Math.floor(x1 * (1 - DESLIZE_POSICAO)));
      const mint = S.mint + h64(C.WETH) + h64(C.USDC) + h64(pl.fee) + h64(pl.tl) + h64(pl.tu) + h64(e) + h64(u) + h64(m0) + h64(m1) + h64(E.conta) + h64(prazo());
      return { to: C.NPM, data: multicall([mint, S.refundETH]), value: e };
    } });
  rodarPassos($('fluxoAbrir'), passos, () => { $('qAporte').dataset.mexido = ''; });
}

// ---------- a carteira toda: saldos lidos direto de cada rede ----------
// Lista fechada de moedas: token que não está aqui (os "airdrops" de golpe, por exemplo) não entra no total.
// Contratos conferidos no explorador de cada rede e na GeckoTerminal em 04/12/2026.
const OUTRAS = {
  bsc: { nome: 'BNB Chain', rpc: 'https://bsc-rpc.publicnode.com', nativo: { sim: 'BNB', gt: '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c' }, gt: 'bsc',
    tokens: [{ c: '0xc748673057861a797275cd8a068abb95a902e8de', sim: 'BabyDoge', d: 9 }] },
  pulsechain: { nome: 'PulseChain', rpc: 'https://rpc.pulsechain.com', nativo: { sim: 'PLS', gt: '0xa1077a294dde1b09bb078844df40758a5d0f9a27' }, gt: 'pulsechain',
    tokens: [
      { c: '0x02dcdd04e3f455d838cd1249292c58f3b79e3c3c', sim: 'ETH', nome: 'ETH trazido do Ethereum', d: 18 },
      { c: '0x15d38573d2feeb82e7ad5187ab8c1d52810b1f07', sim: 'USDC', nome: 'USDC trazido do Ethereum', d: 6 },
      { c: '0x0cb6f5a34ad42ec934882a05265a7d5f59b51a2f', sim: 'USDT', nome: 'USDT trazido do Ethereum', d: 6 },
      { c: '0xefd766ccb38eaf1dfd701853bfce31359239f305', sim: 'DAI', nome: 'DAI trazido do Ethereum', d: 18 },
      { c: '0x6b175474e89094c44da98b954eedeac495271d0f', sim: 'pDAI', nome: 'cópia do DAI feita na criação da PulseChain', d: 18 },
    ] },
};
const SOL_MOEDAS = { SOL: { sim: 'SOL' }, EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: { sim: 'USDC', usd: 1 }, Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: { sim: 'USDT', usd: 1 } };
const SOL_CHAVE = 'pools-endereco-solana';
const solValido = s => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s || '');
function enderecoSol() {
  const q = new URLSearchParams(location.search).get('sol');
  if (solValido(q)) return q;
  try { const s = localStorage.getItem(SOL_CHAVE); return solValido(s) ? s : ''; } catch (e) { return ''; }
}
async function rpcEm(url, corpo) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
async function lerOutraRede(id) {
  const R = OUTRAS[id], eu = h64(E.conta);
  const pedidos = [{ jsonrpc: '2.0', id: 0, method: 'eth_getBalance', params: [E.conta, 'latest'] },
    ...R.tokens.map((t, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'eth_call', params: [{ to: t.c, data: S.balanceOf + eu }, 'latest'] }))];
  const resp = await rpcEm(R.rpc, pedidos);
  if (!Array.isArray(resp) || resp.some(x => x.error)) throw new Error('resposta inesperada');
  const por = {}; resp.forEach(x => por[x.id] = x.result && x.result !== '0x' ? BigInt(x.result) : 0n);
  return [{ sim: R.nativo.sim, q: deUnidade(por[0], 18), gt: R.nativo.gt },
    ...R.tokens.map((t, i) => ({ sim: t.sim, nome: t.nome, q: deUnidade(por[i + 1], t.d), gt: t.c }))];
}
async function lerSolana(end) {
  const j = await (await fetch('https://lite-api.jup.ag/ultra/v1/balances/' + end)).json();
  if (!j || typeof j !== 'object' || Array.isArray(j) || j.error) throw new Error('resposta inesperada');
  return Object.entries(SOL_MOEDAS).map(([m, info]) => ({ sim: info.sim, q: +((j[m] || {}).uiAmount || 0), usd: info.usd }));
}
async function precosGecko(rede, enderecos) { // preço em dólar de cada contrato, pela GeckoTerminal
  const j = await (await fetch(`https://api.geckoterminal.com/api/v2/networks/${rede}/tokens/multi/${enderecos.join(',')}`, { headers: { accept: 'application/json' } })).json();
  const out = {}; for (const t of (j && j.data) || []) out[t.attributes.address.toLowerCase()] = +t.attributes.price_usd || 0;
  return out;
}
async function lerTudo() {
  if (!E.conta) { E.tudo = null; return; }
  const redes = [], erros = [];
  // Base: carteira (já lida) e as posições abertas na Uniswap, com as taxas ainda não coletadas
  if (E.saldo) {
    const naPool = E.posicoes.reduce((a, x) => a + valorUsd(x.i0.sim, x.a0 + x.taxa0) + valorUsd(x.i1.sim, x.a1 + x.taxa1), 0);
    redes.push({ nome: 'Base', moedas: [
      { sim: 'Na pool da Uniswap', nome: E.posicoes.length === 1 ? '1 posição aberta, com as taxas' : `${E.posicoes.length} posições abertas, com as taxas`, v: naPool, semQ: true },
      { sim: 'ETH', q: deUnidade(E.saldo.eth, 18) + deUnidade(E.saldo.weth, 18), v: (deUnidade(E.saldo.eth, 18) + deUnidade(E.saldo.weth, 18)) * E.eth },
      { sim: 'USDC', q: deUnidade(E.saldo.usdc, 6), v: deUnidade(E.saldo.usdc, 6) },
    ] });
  }
  for (const id of ['pulsechain', 'bsc']) {
    try {
      const m = await lerOutraRede(id), p = await precosGecko(OUTRAS[id].gt, m.map(x => x.gt));
      redes.push({ nome: OUTRAS[id].nome, moedas: m.map(x => ({ ...x, v: x.q * (p[x.gt] || 0), semPreco: !(p[x.gt] > 0) })) });
    } catch (e) { erros.push(OUTRAS[id].nome); }
  }
  const sol = enderecoSol();
  if (sol) {
    try {
      const m = await lerSolana(sol);
      const pSol = parseFloat((await (await fetch('https://api.coinbase.com/v2/prices/SOL-USD/spot')).json()).data.amount);
      redes.push({ nome: 'Solana', moedas: m.map(x => ({ ...x, v: x.q * (x.usd || pSol) })) });
    } catch (e) { erros.push('Solana'); }
  }
  E.tudo = { redes, erros, sol: !!sol, quando: Date.now() };
}
function desenharTudo() {
  const el = $('tudo'); if (!el) return;
  if (!E.conta) { el.innerHTML = '<p class="suave">Conecte a carteira para ver o total de tudo o que você tem.</p>'; return; }
  if (!E.tudo) { el.innerHTML = '<p class="suave">Lendo as redes…</p>'; return; }
  const T = E.tudo, valeMostrar = x => x.v >= 0.01 || x.semQ;
  const soma = r => r.moedas.reduce((a, x) => a + (x.v || 0), 0);
  const total = T.redes.reduce((a, r) => a + soma(r), 0);
  const redes = T.redes.map((r, i) => ({ ...r, sub: soma(r), cor: 'c' + (i + 1) }));
  const barra = total > 0 ? `<div class="barra" role="img" aria-label="Quanto está em cada rede">${redes.map(r => `<i class="${r.cor}" data-larg="${(r.sub / total * 100).toFixed(2)}%"></i>`).join('')}</div>` : '';
  const blocos = redes.map(r => {
    const vis = r.moedas.filter(valeMostrar);
    return `<details class="rede"><summary><span><i class="${r.cor}"></i>${esc(r.nome)}</span><b>${usd(r.sub)}</b></summary>
      ${vis.length ? vis.map(x => `<div class="linha"><span>${esc(x.sim)}${x.nome ? `<br><span class="suave peq">${esc(x.nome)}</span>` : ''}</span><b>${usd(x.v)}${x.semQ ? '' : `<span class="suave">${fmtQ(x.q)} ${esc(x.sim)}</span>`}</b></div>`).join('') : '<p class="suave peq">Nada que valha mais de um centavo.</p>'}
    </details>`;
  }).join('');
  const faltaSol = T.sol ? '' : `<details class="extra"><summary>Somar a Solana também</summary><form class="sol" id="formSol"><label class="campo"><span class="peq">Endereço da Solana (Phantom). Fica guardado só neste navegador.</span><input id="campoSol" autocomplete="off" spellcheck="false"></label><button type="submit">Guardar e somar</button></form></details>`;
  el.innerHTML = `<div class="total"><b>${usd(total)}</b><span class="suave">${brl(total * E.usdBrl)}, com o dólar a ${brl(E.usdBrl)}</span></div>
    ${barra}${blocos}
    ${T.erros.length ? `<p class="alerta peq">Não consegui ler ${T.erros.join(' e ')} agora; o total está sem ${T.erros.length === 1 ? 'ela' : 'elas'}. Tento de novo em 5 minutos.</p>` : ''}
    ${faltaSol}
    <details class="extra"><summary>De onde vêm esses números</summary><p class="suave peq">Só o que está nas carteiras, lido direto de cada rede, com a pool da Uniswap e as taxas dela. A Binance não entra. Moedas fora da lista do app (como os tokens de golpe que aparecem sozinhos na carteira) não contam. Preços: Coinbase e GeckoTerminal.</p></details>`;
  posicionar(el);
  const f = $('formSol');
  if (f) f.onsubmit = ev => { ev.preventDefault(); const v = $('campoSol').value.trim();
    if (!solValido(v)) { $('campoSol').setCustomValidity('Esse não parece um endereço da Solana.'); $('campoSol').reportValidity(); return; }
    try { localStorage.setItem(SOL_CHAVE, v); } catch (e) {}
    E.tudo = null; desenharTudo(); lerTudo().then(desenharTudo); };
}

// ---------- ciclo ----------
let lendo = false;
async function atualizar() {
  if (lendo) return; lendo = true;
  if (E.conta && !E.posLidas) { $('posicoes').innerHTML = '<p class="suave">Lendo as suas posições…</p>'; desenharTudo(); } // a primeira leitura demora: avisa em vez de pedir a carteira
  try {
    lerCotacoes().then(desenharCotacoes).catch(() => {}); // à parte: não atrasa nem derruba a leitura da rede
    await lerCoinbase(); await lerPools(); desenharMercado(); if (!E.fluxoAtivo) desenharFaixas();
    verPools(); // à parte, depois das pools do app (para marcar quais são elas)
    await lerRendimento().catch(() => {}); // sem histórico na rede, o plano sai sem a estimativa
    await lerVelas().catch(() => {}); // sem a Coinbase, a comparação sai sem os dias dentro da faixa
    desenharMercado();
    if (E.aba === 'abrir') lerTeste();
    if (!E.fluxoAtivo) desenharPlano(); // a aba de abrir não espera a leitura das posições, que demora
    if (E.conta) {
      await lerSaldos();
      if (!E.fluxoAtivo) desenharPlano();
      E.posicoes = await lerPosicoes(); E.posLidas = true;
      avisarSeSaiu();
      desenharTudo(); await lerTudo().catch(() => {}); desenharTudo();
    } else desenharTudo();
    if (!E.fluxoAtivo) { desenharPosicoes(); desenharSaldos(); desenharPlano(); } // não apaga passos em andamento
    $('ultima').textContent = 'Última leitura às ' + new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) + '. Relê sozinho a cada 5 minutos.';
    if (E.aba === 'abrir') lerTeste();
  } catch (e) {
    $('ultima').innerHTML = '<span class="alerta">Não consegui ler a rede agora: ' + esc(e.message) + '. Tento de novo em 5 minutos.</span>';
  } finally { lendo = false; }
}
const ABAS = ['posicoes', 'abrir', 'mercado'];
function mostrarAba(a) {
  if (!ABAS.includes(a)) a = 'posicoes';
  E.aba = a;
  document.querySelectorAll('.aba').forEach(s => { s.hidden = s.id !== 'aba-' + a; });
  document.querySelectorAll('.abas [data-aba]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.aba === a)));
  try { history.replaceState(null, '', location.pathname + location.search + '#' + a); } catch (e) { /* sem histórico, a aba só não fica no endereço */ }
  desenharGrafico(); desenharLinhasCot(); // desenhos feitos com a aba escondida saem sem largura
  if (a === 'abrir') lerTeste();
}
function avisarSeSaiu() {
  for (const x of E.posicoes) {
    const antes = E.antes[x.id];
    if (antes === true && !x.dentro && 'Notification' in window && Notification.permission === 'granted')
      new Notification('Posição fora da faixa', { body: `A posição nº ${x.id} saiu da faixa e parou de render. Abra o app para ver as opções.` });
    E.antes[x.id] = x.dentro;
  }
}
function mostrarConta() {
  $('conta').textContent = E.conta ? curto(E.conta) + (E.soLeitura ? ', só leitura' : ', conectada') + ' na rede Base.' : 'Carteira não conectada.';
  $('btnConectar').hidden = !!E.conta && !E.soLeitura;
}
async function conectar() {
  if (!window.ethereum) { $('conta').textContent = 'MetaMask não encontrada. Abra este link no navegador com a extensão, ou no navegador do app MetaMask no celular.'; return; }
  try {
    const contas = await window.ethereum.request({ method: 'eth_requestAccounts' });
    const rede = await window.ethereum.request({ method: 'eth_chainId' });
    if (rede !== REDE) await window.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: REDE }] });
    E.conta = contas[0]; E.soLeitura = false; mostrarConta(); atualizar();
  } catch (e) { $('conta').textContent = e && e.code === 4001 ? 'Conexão recusada na MetaMask.' : 'Não deu para conectar: ' + (e.message || e); }
}
function ligar() {
  // dentro de outra página (moldura), o app não funciona: evita que um site falso esconda botões por cima dele
  if (window.top !== window.self) { document.body.textContent = 'Este app só funciona aberto direto no endereço dele.'; return; }
  const q = new URLSearchParams(location.search).get('conta');
  if (q && /^0x[0-9a-fA-F]{40}$/.test(q)) { E.conta = q; E.soLeitura = true; }
  $('btnConectar').onclick = conectar;
  $('btnAtualizar').onclick = atualizar;
  $('btnAvisos').onclick = async () => {
    if (!('Notification' in window)) { $('ultima').textContent = 'Este navegador não mostra avisos.'; return; }
    const r = await Notification.requestPermission();
    $('btnAvisos').textContent = r === 'granted' ? 'Avisos ligados nesta aba' : 'Avisos recusados pelo navegador';
  };
  document.addEventListener('input', ev => { if (ev.target.id === 'qAporte') { ev.target.dataset.mexido = '1'; desenharSaldos(); desenharPlano(); } });
  document.addEventListener('change', ev => { if (ev.target.name === 'pool' || ev.target.name === 'faixa') { desenharPlano(); desenharGrafico(); desenharSaldos(); if (ev.target.name === 'pool') lerTeste(); } });
  document.addEventListener('toggle', ev => { const d = ev.target; if (d && d.dataset && d.dataset.exp) E.exp[d.dataset.exp] = d.open; }, true);
  let espera; window.addEventListener('resize', () => { clearTimeout(espera); espera = setTimeout(() => { desenharGrafico(); desenharLinhasCot(); }, 150); });
  ligarGrafFaixa();
  document.addEventListener('click', ev => {
    const b = ev.target.closest('button'); if (!b) return;
    if (b.id === 'btnAbrir') { acaoAbrir(); return; }
    if (b.dataset.aba) { mostrarAba(b.dataset.aba); return; }
    if (b.dataset.teste) { E.testeDias = +b.dataset.teste; desenharTeste(); return; }
    if (b.dataset.vela) { E.vela = +b.dataset.vela; document.querySelectorAll('[data-vela]').forEach(o => o.setAttribute('aria-pressed', String(o === b))); desenharCotacoes(); return; }
    if (b.dataset.rede) { E.redePools = b.dataset.rede; document.querySelectorAll('[data-rede]').forEach(o => o.setAttribute('aria-pressed', String(o === b))); verPools(); return; }
    if (b.dataset.periodo) { E.periodo = +b.dataset.periodo; document.querySelectorAll('[data-periodo]').forEach(o => o.setAttribute('aria-pressed', String(o === b))); desenharCotacoes(); return; }
    if (b.dataset.pct) { const F = livreUsd(); if (!F) return; const c = $('qAporte');
      c.value = fmt(Math.floor(F.total * +b.dataset.pct) / 100, 2); c.dataset.mexido = '1'; desenharSaldos(); desenharPlano(); return; }
    const art = b.closest('.posicao'); if (!art || !b.dataset.acao) return;
    const x = E.posicoes.find(p => String(p.id) === art.dataset.id), alvo = art.querySelector('.fluxo');
    if (b.dataset.acao === 'coletar') acaoColetar(x, alvo);
    if (b.dataset.acao === 'tirar') acaoTirar(x, alvo);
    if (b.dataset.acao === 'remanejar') acaoTirar(x, alvo, () => { mostrarAba('abrir'); const av = $('avisoAbrir'); av.textContent = 'Liquidez tirada. Agora escolha a faixa nova.'; av.hidden = false; window.scrollTo(0, 0); });
  });
  if (window.ethereum) {
    if (!E.soLeitura) window.ethereum.request({ method: 'eth_accounts' }).then(c => { if (c && c[0]) { E.conta = c[0]; mostrarConta(); atualizar(); } }).catch(() => {});
    window.ethereum.on && window.ethereum.on('accountsChanged', c => { E.conta = c[0] || null; E.posicoes = []; E.saldo = null; mostrarConta(); atualizar(); });
    window.ethereum.on && window.ethereum.on('chainChanged', () => atualizar());
  }
  mostrarAba(location.hash.slice(1));
  mostrarConta(); atualizar();
  setInterval(atualizar, 5 * 60 * 1000);
}
document.addEventListener('DOMContentLoaded', ligar);
