/*
 * Chess AI — game + application logic
 *
 * ES module. Imports { t, applyStaticI18n } from ./i18n.js and translates the
 * static markup on boot. All user-facing strings go through t(); AI prompt
 * strings intentionally remain English.
 *
 * Game: full chess rules engine — legal move generation including castling,
 * en passant and promotion, check/checkmate detection, plus an alpha-beta
 * search with piece-square evaluation as the built-in offline opponent.
 * Playable offline against the built-in engine.
 *
 * Optional AI opponent via OpenAI-compatible endpoint; every AI move is
 * validated against the legal move list before being applied.
 * Storage: localStorage key 'chess-ai'.
 */

import { t, applyStaticI18n } from './i18n.js';
const AI_LANG_NAME={en:'English',zh:'Chinese',hi:'Hindi',es:'Spanish',fr:'French',id:'Indonesian',pt:'Portuguese',ru:'Russian',ar:'Arabic',ja:'Japanese',ko:'Korean',vn:'Vietnamese'}[(document.documentElement.lang||'en').slice(0,2).toLowerCase()]||'English';
const AI_LANG_NOTE='\nWrite the "thought" field in '+AI_LANG_NAME+'.';


applyStaticI18n();

(function(){
'use strict';

/* ===== RULES START ===== */
const FILES='abcdefgh';
/* Far above material values so mate always beats a quiet eval, while ply keeps faster mates higher. */
const MATE=100000;
const VAL={p:100,n:320,b:330,r:500,q:900,k:20000};
const GLYPH={white:{k:'♚',q:'♛',r:'♜',b:'♝',n:'♞',p:'♟'},black:{k:'♚',q:'♛',r:'♜',b:'♝',n:'♞',p:'♟'}};
const NAME={k:'king',q:'queen',r:'rook',b:'bishop',n:'knight',p:'pawn'};
/* cells[0] is a8; index math uses row 0 as rank 8 so FEN rows map directly. */
const START_FEN='rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

let pieceSeq=0;
function nid(){ return 'p'+(++pieceSeq); }
function other(c){ return c==='white'?'black':'white'; }
function onBoard(x,y){ return x>=0&&x<8&&y>=0&&y<8; }
function sq(i){ return FILES[i%8]+(8-((i/8)|0)); }
function sqIndex(s){ const x=FILES.indexOf(s[0]), y=8-Number(s[1]); return y*8+x; }

function initialCells(){
  const cells=new Array(64).fill(null);
  const rows=START_FEN.split(' ')[0].split('/');
  for(let y=0;y<8;y++){
    let x=0;
    for(const ch of rows[y]){
      if(ch>='1'&&ch<='8'){ x+=Number(ch); continue; }
      cells[y*8+x]={t:ch.toLowerCase(),c:ch===ch.toUpperCase()?'white':'black',id:nid()};
      x++;
    }
  }
  return cells;
}

function initialState(){
  return {cells:initialCells(),turn:'white',ep:-1,castle:{wk:true,wq:true,bk:true,bq:true},half:0};
}

function kingSquare(st,color){
  for(let i=0;i<64;i++){
    const p=st.cells[i];
    if(p && p.t==='k' && p.c===color) return i;
  }
  return -1;
}

/* Sliding attacks stop at the first occupied square; that blocker may itself be the attacker. */
function isAttacked(st,i,by){
  const x=i%8, y=(i/8)|0;
  /* pawns: white attacks from the rank below (y+1), black from above (y-1) */
  const pdir = by==='white' ? 1 : -1;
  for(let s=-1;s<=1;s+=2){
    const nx=x+s, ny=y+pdir;
    if(!onBoard(nx,ny)) continue;
    const p=st.cells[ny*8+nx];
    if(p && p.c===by && p.t==='p') return true;
  }
  const noff=[[1,2],[2,1],[-1,2],[-2,1],[1,-2],[2,-1],[-1,-2],[-2,-1]];
  for(let k=0;k<8;k++){
    const nx=x+noff[k][0], ny=y+noff[k][1];
    if(!onBoard(nx,ny)) continue;
    const p=st.cells[ny*8+nx];
    if(p && p.c===by && p.t==='n') return true;
  }
  for(let dy=-1;dy<=1;dy++){
    for(let dx=-1;dx<=1;dx++){
      if(!dx && !dy) continue;
      const nx=x+dx, ny=y+dy;
      if(!onBoard(nx,ny)) continue;
      const p=st.cells[ny*8+nx];
      if(p && p.c===by && p.t==='k') return true;
    }
  }
  const ortho=[[1,0],[-1,0],[0,1],[0,-1]];
  for(let k=0;k<4;k++){
    let nx=x+ortho[k][0], ny=y+ortho[k][1];
    while(onBoard(nx,ny)){
      const p=st.cells[ny*8+nx];
      if(p){
        if(p.c===by && (p.t==='r'||p.t==='q')) return true;
        break;
      }
      nx+=ortho[k][0]; ny+=ortho[k][1];
    }
  }
  const diag=[[1,1],[1,-1],[-1,1],[-1,-1]];
  for(let k=0;k<4;k++){
    let nx=x+diag[k][0], ny=y+diag[k][1];
    while(onBoard(nx,ny)){
      const p=st.cells[ny*8+nx];
      if(p){
        if(p.c===by && (p.t==='b'||p.t==='q')) return true;
        break;
      }
      nx+=diag[k][0]; ny+=diag[k][1];
    }
  }
  return false;
}

function inCheck(st,color){
  const k=kingSquare(st,color);
  if(k<0) return true;
  return isAttacked(st,k,other(color));
}

function pushPawn(out,from,to,promo){
  if(promo){ out.push({from:from,to:to,promo:'q'}); out.push({from:from,to:to,promo:'r'}); out.push({from:from,to:to,promo:'b'}); out.push({from:from,to:to,promo:'n'}); }
  else out.push({from:from,to:to});
}

/* Castling checks only king transit squares here; legalMoves verifies the destination too. */
function pseudoMoves(st){
  const out=[];
  const me=st.turn, them=other(me);
  for(let i=0;i<64;i++){
    const p=st.cells[i];
    if(!p || p.c!==me) continue;
    const x=i%8, y=(i/8)|0;
    if(p.t==='p'){
      const dir = me==='white' ? -1 : 1;
      const startRank = me==='white' ? 6 : 1;
      const lastRank = me==='white' ? 0 : 7;
      const oneY=y+dir;
      if(onBoard(x,oneY)){
        const one=oneY*8+x;
        if(!st.cells[one]){
          pushPawn(out,i,one,oneY===lastRank);
          const twoY=y+dir*2;
          if(y===startRank && onBoard(x,twoY) && !st.cells[twoY*8+x]) out.push({from:i,to:twoY*8+x});
        }
        for(let s=-1;s<=1;s+=2){
          const nx=x+s;
          if(!onBoard(nx,oneY)) continue;
          const j=oneY*8+nx;
          const q=st.cells[j];
          if(q && q.c===them) pushPawn(out,i,j,oneY===lastRank);
          else if(j===st.ep) out.push({from:i,to:j,ep:true});
        }
      }
    }else if(p.t==='n'){
      const noff=[[1,2],[2,1],[-1,2],[-2,1],[1,-2],[2,-1],[-1,-2],[-2,-1]];
      for(let k=0;k<8;k++){
        const nx=x+noff[k][0], ny=y+noff[k][1];
        if(!onBoard(nx,ny)) continue;
        const q=st.cells[ny*8+nx];
        if(q && q.c===me) continue;
        out.push({from:i,to:ny*8+nx});
      }
    }else if(p.t==='b'||p.t==='r'||p.t==='q'){
      const dirs=[];
      if(p.t==='b'||p.t==='q') dirs.push([1,1],[1,-1],[-1,1],[-1,-1]);
      if(p.t==='r'||p.t==='q') dirs.push([1,0],[-1,0],[0,1],[0,-1]);
      for(let k=0;k<dirs.length;k++){
        let nx=x+dirs[k][0], ny=y+dirs[k][1];
        while(onBoard(nx,ny)){
          const j=ny*8+nx, q=st.cells[j];
          if(q){
            if(q.c!==me) out.push({from:i,to:j});
            break;
          }
          out.push({from:i,to:j});
          nx+=dirs[k][0]; ny+=dirs[k][1];
        }
      }
    }else if(p.t==='k'){
      for(let dy=-1;dy<=1;dy++){
        for(let dx=-1;dx<=1;dx++){
          if(!dx && !dy) continue;
          const nx=x+dx, ny=y+dy;
          if(!onBoard(nx,ny)) continue;
          const q=st.cells[ny*8+nx];
          if(q && q.c===me) continue;
          out.push({from:i,to:ny*8+nx});
        }
      }
      const rank = me==='white' ? 7 : 0;
      if(i===rank*8+4){
        const kRight = me==='white' ? st.castle.wk : st.castle.bk;
        const rk = st.cells[rank*8+7];
        if(kRight && rk && rk.t==='r' && rk.c===me && !st.cells[rank*8+5] && !st.cells[rank*8+6]
           && !isAttacked(st,rank*8+4,them) && !isAttacked(st,rank*8+5,them)){
          out.push({from:i,to:rank*8+6,castle:'k'});
        }
        const qRight = me==='white' ? st.castle.wq : st.castle.bq;
        const rq = st.cells[rank*8+0];
        if(qRight && rq && rq.t==='r' && rq.c===me && !st.cells[rank*8+1] && !st.cells[rank*8+2] && !st.cells[rank*8+3]
           && !isAttacked(st,rank*8+4,them) && !isAttacked(st,rank*8+3,them)){
          out.push({from:i,to:rank*8+2,castle:'q'});
        }
      }
    }
  }
  return out;
}

/* applyMove mutates the board and returns a closure so search can try moves cheaply. */
function applyMove(st,mv){
  const cells=st.cells;
  const p=cells[mv.from];
  const prevEp=st.ep, prevHalf=st.half, prevTurn=st.turn, prevCastle=st.castle;
  const castle={wk:prevCastle.wk,wq:prevCastle.wq,bk:prevCastle.bk,bq:prevCastle.bq};

  let capPiece=null, capSq=-1;
  if(mv.ep){
    /* EP captures the pawn beside the destination, not the empty target square. */
    capSq=mv.to + (prevTurn==='white' ? 8 : -8);
    capPiece=cells[capSq]||null;
    cells[capSq]=null;
  }else if(cells[mv.to]){
    capSq=mv.to;
    capPiece=cells[mv.to];
  }

  cells[mv.from]=null;
  cells[mv.to]= mv.promo ? {t:mv.promo,c:p.c,id:p.id} : p;

  let rookFrom=-1, rookTo=-1;
  if(mv.castle){
    const rank= prevTurn==='white' ? 7 : 0;
    if(mv.castle==='k'){ rookFrom=rank*8+7; rookTo=rank*8+5; }
    else { rookFrom=rank*8+0; rookTo=rank*8+3; }
    cells[rookTo]=cells[rookFrom];
    cells[rookFrom]=null;
  }

  if(p.t==='k'){
    if(p.c==='white'){ castle.wk=false; castle.wq=false; }
    else { castle.bk=false; castle.bq=false; }
  }
  if(p.t==='r'){
    if(mv.from===63) castle.wk=false;
    if(mv.from===56) castle.wq=false;
    if(mv.from===7) castle.bk=false;
    if(mv.from===0) castle.bq=false;
  }
  if(capPiece && capPiece.t==='r'){
    if(capSq===63) castle.wk=false;
    if(capSq===56) castle.wq=false;
    if(capSq===7) castle.bk=false;
    if(capSq===0) castle.bq=false;
  }
  st.castle=castle;

  /* ep stores only the skipped midpoint; a double push elsewhere clears it. */
  st.ep = (p.t==='p' && !mv.promo && Math.abs((mv.to>>3)-(mv.from>>3))===2) ? ((mv.to+mv.from)>>1) : -1;
  st.half = (p.t==='p' || capPiece) ? 0 : prevHalf+1;
  st.turn = other(prevTurn);

  return function undo(){
    if(rookFrom>=0){ cells[rookFrom]=cells[rookTo]; cells[rookTo]=null; }
    cells[mv.from]=p;
    cells[mv.to]=null;
    if(capPiece) cells[capSq]=capPiece;
    st.castle=prevCastle;
    st.ep=prevEp;
    st.half=prevHalf;
    st.turn=prevTurn;
  };
}

/* A pseudo-legal move is legal only when the mover's king is safe after it. */
function legalMoves(st){
  const res=[];
  const me=st.turn;
  const moves=pseudoMoves(st);
  for(let k=0;k<moves.length;k++){
    const undo=applyMove(st,moves[k]);
    if(!inCheck(st,me)) res.push(moves[k]);
    undo();
  }
  return res;
}

function toFEN(st){
  let out='';
  for(let y=0;y<8;y++){
    let empty=0;
    for(let x=0;x<8;x++){
      const p=st.cells[y*8+x];
      if(!p){ empty++; continue; }
      if(empty){ out+=empty; empty=0; }
      out += p.c==='white' ? p.t.toUpperCase() : p.t;
    }
    if(empty) out+=empty;
    if(y<7) out+='/';
  }
  const cast=(st.castle.wk?'K':'')+(st.castle.wq?'Q':'')+(st.castle.bk?'k':'')+(st.castle.bq?'q':'');
  return out+' '+(st.turn==='white'?'w':'b')+' '+(cast||'-')+' '+(st.ep>=0?sq(st.ep):'-')+' '+st.half+' 1';
}

/* ---- evaluation & search (the built-in fallback engine) ---- */
const PST={
  p:[0,0,0,0,0,0,0,0, 50,50,50,50,50,50,50,50, 10,10,20,30,30,20,10,10, 5,5,10,25,25,10,5,5, 0,0,0,20,20,0,0,0, 5,-5,-10,0,0,-10,-5,5, 5,10,10,-20,-20,10,10,5, 0,0,0,0,0,0,0,0],
  n:[-50,-40,-30,-30,-30,-30,-40,-50, -40,-20,0,0,0,0,-20,-40, -30,0,10,15,15,10,0,-30, -30,5,15,20,20,15,5,-30, -30,0,15,20,20,15,0,-30, -30,5,10,15,15,10,5,-30, -40,-20,0,5,5,0,-20,-40, -50,-40,-30,-30,-30,-30,-40,-50],
  b:[-20,-10,-10,-10,-10,-10,-10,-20, -10,0,0,0,0,0,0,-10, -10,0,5,10,10,5,0,-10, -10,5,5,10,10,5,5,-10, -10,0,10,10,10,10,0,-10, -10,10,10,10,10,10,10,-10, -10,5,0,0,0,0,5,-10, -20,-10,-10,-10,-10,-10,-10,-20],
  r:[0,0,0,0,0,0,0,0, 5,10,10,10,10,10,10,5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, 0,0,0,5,5,0,0,0],
  q:[-20,-10,-10,-5,-5,-10,-10,-20, -10,0,0,0,0,0,0,-10, -10,0,5,5,5,5,0,-10, -5,0,5,5,5,5,0,-5, 0,0,5,5,5,5,0,-5, -10,5,5,5,5,5,0,-10, -10,0,5,0,0,0,0,-10, -20,-10,-10,-5,-5,-10,-10,-20],
  k:[-30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30, -20,-30,-30,-40,-40,-30,-30,-20, -10,-20,-20,-20,-20,-20,-20,-10, 20,20,0,0,0,0,20,20, 20,30,10,0,0,10,30,20]
};

function evaluate(st){
  let score=0;
  for(let i=0;i<64;i++){
    const p=st.cells[i];
    if(!p) continue;
    /* PST is written from White's side; i^56 mirrors the same square for Black. */
    const v=VAL[p.t] + (PST[p.t] ? PST[p.t][p.c==='white' ? i : (i^56)] : 0);
    score += p.c==='white' ? v : -v;
  }
  return st.turn==='white' ? score : -score;
}

function orderMoves(st,moves){
  moves.sort(function(a,b){
    return scoreMove(st,b)-scoreMove(st,a);
  });
  return moves;
}
function scoreMove(st,mv){
  /* Cheap MVV-LVA: prefer taking valuable pieces with cheap attackers. */
  let s=0;
  const victim=st.cells[mv.to];
  if(victim) s+=VAL[victim.t]*10 - VAL[st.cells[mv.from].t];
  if(mv.promo) s+=VAL[mv.promo]+500;
  if(mv.ep) s+=100;
  return s;
}

/* Quiescence searches only forcing moves so quiet positions are not misevaluated at the horizon. */
function quiesce(st,alpha,beta,ctx,qd){
  ctx.nodes++;
  if((ctx.nodes&255)===0 && performance.now()>ctx.deadline){ ctx.stop=true; return evaluate(st); }
  const stand=evaluate(st);
  if(qd>=3 || stand>=beta) return stand;
  if(stand>alpha) alpha=stand;
  const caps=legalMoves(st).filter(function(m){ return st.cells[m.to] || m.ep || m.promo; });
  orderMoves(st,caps);
  for(let k=0;k<caps.length;k++){
    const undo=applyMove(st,caps[k]);
    const sc=-quiesce(st,-beta,-alpha,ctx,qd+1);
    undo();
    if(ctx.stop) break;
    if(sc>=beta) return sc;
    if(sc>alpha) alpha=sc;
  }
  return alpha;
}

/* Subtracting ply makes a mate in fewer moves score better than a slower mate. */
function negamax(st,depth,alpha,beta,ctx,ply){
  ctx.nodes++;
  if((ctx.nodes&255)===0 && performance.now()>ctx.deadline){ ctx.stop=true; return evaluate(st); }
  if(depth<=0) return quiesce(st,alpha,beta,ctx,0);
  const moves=legalMoves(st);
  if(!moves.length) return inCheck(st,st.turn) ? -MATE+ply : 0;
  orderMoves(st,moves);
  let best=-Infinity;
  for(let k=0;k<moves.length;k++){
    const undo=applyMove(st,moves[k]);
    const sc=-negamax(st,depth-1,-beta,-alpha,ctx,ply+1);
    undo();
    if(sc>best) best=sc;
    if(best>alpha) alpha=best;
    if(alpha>=beta) break;
    if(ctx.stop) break;
  }
  return best;
}

/* Re-search root moves each depth; keep only a fully completed iteration's winner. */
function searchMove(st,budgetMs){
  const rootMoves=legalMoves(st);
  if(!rootMoves.length) return null;
  orderMoves(st,rootMoves);
  const ctx={nodes:0,stop:false,deadline:performance.now()+(budgetMs||650)};
  let best=rootMoves[0];
  for(let depth=1;depth<=4;depth++){
    let iterBest=null, iterScore=-Infinity, alpha=-Infinity;
    for(let k=0;k<rootMoves.length;k++){
      const undo=applyMove(st,rootMoves[k]);
      const sc=-negamax(st,depth-1,-Infinity,-alpha,ctx,1);
      undo();
      if(ctx.stop) break;
      if(sc>iterScore){ iterScore=sc; iterBest=rootMoves[k]; }
      if(sc>alpha) alpha=sc;
    }
    if(iterBest && !ctx.stop) best=iterBest;
    if(ctx.stop || performance.now()>ctx.deadline) break;
  }
  return best;
}
/* ===== RULES END ===== */

/* ------------------------------------------------------------------ *
 * Config (same conventions as the other aikit tools)
 * ------------------------------------------------------------------ */
const $=(s,r)=>(r||document).querySelector(s);
const $$=(s,r)=>Array.from((r||document).querySelectorAll(s));
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

const LS_KEY='chess-ai';
const DEFAULT_CFG={baseUrl:'',apiKey:'',model:'',temperature:0.3,undoAi:false};
const S={cfg:Object.assign({},DEFAULT_CFG)};

function saveCfg(){ try{ localStorage.setItem(LS_KEY,JSON.stringify({cfg:S.cfg})); }catch(e){} }
function loadCfg(){
  let d=null;
  try{ d=JSON.parse(localStorage.getItem(LS_KEY)||'null'); }catch(e){ d=null; }
  if(d && d.cfg) S.cfg=Object.assign({},DEFAULT_CFG,d.cfg);
}
function modelReady(){
  /* Custom endpoints may be keyless; only OpenAI's hosted API requires a bearer key. */
  const c=S.cfg;
  if(!String(c.baseUrl||'').trim() || !String(c.model||'').trim()) return false;
  if(c.apiKey && c.apiKey.trim()) return true;
  return !/api\.openai\.com/i.test(c.baseUrl);
}
function resolveEndpoint(raw){
  let u=String(raw||'').trim().replace(/\s+/g,'');
  if(!u) return '';
  u=u.replace(/\/+$/,'');
  if(/\/chat\/completions$/i.test(u)) return u;
  if(/\/v\d+[a-z0-9]*$/i.test(u)) return u+'/chat/completions';
  return u+'/v1/chat/completions';
}
function modelsEndpoint(){ return resolveEndpoint(S.cfg.baseUrl).replace(/\/chat\/completions$/i,'')+'/models'; }
function authHeaders(cfg){
  const h={'Content-Type':'application/json'};
  if(cfg.apiKey && cfg.apiKey.trim()) h.Authorization='Bearer '+cfg.apiKey.trim();
  return h;
}
function describeFetchError(err){
  if(err && err.name==='AbortError') return t('err.timeout');
  if(err && err.status) return err.message;
  if(err instanceof TypeError) return t('err.unreachable');
  return (err && err.message) || t('err.generic');
}

async function chat(messages,opts){
  opts=opts||{};
  const url=resolveEndpoint(S.cfg.baseUrl);
  if(!url) throw new Error(t('err.noEndpointUrl'));
  const body={
    model:S.cfg.model,
    messages:messages,
    temperature: opts.temperature!=null ? opts.temperature : Number(S.cfg.temperature),
    max_tokens: opts.maxTokens || 220,
    stream:false
  };
  const ctrl=typeof AbortController!=='undefined' ? new AbortController() : null;
  const timer=ctrl ? setTimeout(function(){ ctrl.abort(); },25000) : null;
  let res;
  try{
    res=await fetch(url,{method:'POST',headers:authHeaders(S.cfg),body:JSON.stringify(body),signal:ctrl?ctrl.signal:undefined});
  }catch(err){
    if(timer) clearTimeout(timer);
    throw new Error(describeFetchError(err));
  }
  if(timer) clearTimeout(timer);
  if(!res.ok){
    let detail='';
    try{
      const txt=await res.text();
      try{
        const j=JSON.parse(txt);
        detail=(j && j.error && (j.error.message||j.error)) || j.message || '';
      }catch(e2){ detail=txt; }
    }catch(e3){}
    const err=new Error(t('err.requestFailed',{status:res.status})+(detail?': '+String(detail).slice(0,240):''));
    err.status=res.status;
    throw err;
  }
  let data;
  try{ data=await res.json(); }
  catch(e4){ throw new Error(t('err.notJson')); }
  const msg=data && data.choices && data.choices[0] && data.choices[0].message;
  let content=msg ? msg.content : '';
  if(Array.isArray(content)) content=content.map(c=>(c && (c.text||c.content)) || '').join('');
  content=String(content||'').trim();
  if(!content) throw new Error(t('err.emptyReply'));
  return content;
}

/* ------------------------------------------------------------------ *
 * Game state
 * ------------------------------------------------------------------ */
const G={
  st:initialState(),
  player:'white',
  started:false,
  over:false,
  winner:null,
  result:'',
  selected:-1,
  last:null,
  moves:[],
  thinking:false,
  note:'',
  thought:'',
  promo:null
};

const pieceEls=new Map();
let aiTimer=null;

function flipped(){ return G.player==='black'; }
/* Game coordinates stay fixed; only the display mirrors both axes for Black. */
function disp(i){
  const x=i%8, y=(i/8)|0;
  return flipped() ? {x:7-x,y:7-y} : {x:x,y:y};
}

/* ------------------------------------------------------------------ *
 * Board furniture
 * ------------------------------------------------------------------ */
function drawSquares(){
  const host=$('#squares');
  const parts=[];
  for(let y=0;y<8;y++){
    for(let x=0;x<8;x++){
      const light=(x+y)%2===0;
      const dx=flipped()?7-x:x, dy=flipped()?7-y:y;
      let coords='';
      if(dy===7) coords+='<span class="coord file">'+FILES[dx]+'</span>';
      if(dx===0) coords+='<span class="coord rank">'+(8-dy)+'</span>';
      parts.push('<div class="sq '+(light?'light':'dark')+'">'+coords+'</div>');
    }
  }
  host.innerHTML=parts.join('');
}

function renderPieces(){
  const layer=$('#pieces');
  const turnCheck=G.started && !G.over && inCheck(G.st, G.st.turn);
  const seen={};
  for(let i=0;i<64;i++){
    const p=G.st.cells[i];
    if(!p) continue;
    seen[p.id]=1;
    let el=pieceEls.get(p.id);
    if(!el){
      el=document.createElement('div');
      el.className='piece '+p.c+' enter';
      el.dataset.type=p.t;
      el.innerHTML='<svg viewBox="0 0 100 100" aria-hidden="true"><text x="50" y="50" dominant-baseline="central">'+GLYPH[p.c][p.t]+'</text></svg>';
      layer.appendChild(el);
      pieceEls.set(p.id,el);
      (function(node){ setTimeout(function(){ node.classList.remove('enter'); },320); })(el);
    }else if(el.dataset.type!==p.t){
      el.dataset.type=p.t;
      el.querySelector('text').textContent=GLYPH[p.c][p.t];
    }
    const d=disp(i);
    el.style.setProperty('--x',d.x);
    el.style.setProperty('--y',d.y);
    el.classList.toggle('sel',G.selected===i);
    el.classList.toggle('check',turnCheck && p.t==='k' && p.c===G.st.turn);
  }
  const dead=[];
  pieceEls.forEach(function(el,id){ if(!seen[id]) dead.push([id,el]); });
  dead.forEach(function(pair){
    const el=pair[1];
    el.classList.remove('sel');
    el.classList.add('dead');
    setTimeout(function(){ if(el.parentNode) el.parentNode.removeChild(el); pieceEls.delete(pair[0]); },300);
  });
}

function renderHints(){
  const hints=[];
  const shade=[];
  if(G.started && G.last){
    for(const i of [G.last.from,G.last.to]){
      const d=disp(i);
      shade.push('<i class="mk last" style="--x:'+d.x+';--y:'+d.y+'"></i>');
    }
  }
  if(G.started && !G.over && G.selected>=0 && G.st.turn===G.player){
    const moves=legalMoves(G.st);
    for(let k=0;k<moves.length;k++){
      if(moves[k].from!==G.selected) continue;
      const d=disp(moves[k].to);
      const cap=G.st.cells[moves[k].to];
      hints.push('<i class="mk '+(cap?'cap':'dot')+'" style="--x:'+d.x+';--y:'+d.y+'"></i>');
    }
  }
  $('#shade').innerHTML=shade.join('');
  $('#hints').innerHTML=hints.join('');
}

function renderStatus(){
  const inChk=G.started && !G.over && inCheck(G.st, G.st.turn);
  const dot=$('#turnDot'), chip=$('#turnChip'), sub=$('#turnSub');

  if(!G.started){
    chip.textContent=t('status.ready');
    sub.textContent=t('status.choose');
    dot.className='turnDot';
  }else if(G.over){
    chip.textContent = G.winner ? (G.winner===G.player?t('result.youWin'):t('result.aiWin')) : t('result.draw');
    sub.textContent = G.winner ? t(G.winner==='white'?'result.whiteWins':'result.blackWins') : t('result.gameDrawn');
    dot.className='turnDot done';
  }else{
    chip.textContent=(G.st.turn===G.player ? t('status.yourMove') : (G.thinking?t('status.aiThinking'):t('status.aiToMove')));
    sub.textContent=t(G.st.turn==='white'?'color.white':'color.black')+(inChk?t('status.checkSuffix'):'');
    dot.className='turnDot '+(G.st.turn==='white'?'white':'black')+(G.thinking?' thinking':'');
  }

  $('#checkBadge').hidden=!(inChk && !G.over);
  $('#hintLine').textContent = !G.started
    ? t('hint.dragPiece')
    : (G.over ? t('hint.over')
      : (G.thinking ? t('hint.validating') : (G.st.turn===G.player ? t('hint.dragOrTap') : t('hint.aiChoosing'))));

  const thought=$('#thought');
  if(G.note){
    thought.hidden=false;
    thought.innerHTML='<b>AI</b>'+esc(G.note);
  }else if(G.thought && G.started && !G.over){
    thought.hidden=false;
    thought.innerHTML='<b>AI</b>'+esc(G.thought);
  }else{
    thought.hidden=true;
    thought.textContent='';
  }

  $('#undoBtn').disabled=!G.moves.length || G.thinking;
  $('#board').className='board'+(G.started && !G.over && !G.thinking && G.st.turn===G.player && !G.promo ? ' act' : '');
}

function moveText(st,mv){
  if(mv.castle) return mv.castle==='k'?'O-O':'O-O-O';
  const cap=st.cells[mv.to] || mv.ep;
  return sq(mv.from)+(cap?'×':'–')+sq(mv.to)+(mv.promo?'='+mv.promo.toUpperCase():'');
}

function renderLog(){
  const list=$('#moveList');
  if(!G.moves.length){
    list.innerHTML='<li class="mvEmpty">'+esc(t('moves.empty'))+'</li>';
  }else{
    const rows=[];
    for(let k=0;k<G.moves.length;k+=2){
      const a=G.moves[k], b=G.moves[k+1];
      rows.push('<li class="mv"><span class="mvNo">'+(k/2+1)+'.</span>'
        +'<span class="mvGlyph white">'+GLYPH[a.piece.c][a.piece.t]+'</span>'
        +'<span class="mvTxt">'+esc(a.text)+'</span>'
        +(b ? '<span class="mvGlyph black">'+GLYPH[b.piece.c][b.piece.t]+'</span><span class="mvTxt">'+esc(b.text)+'</span>' : '<span class="mvTxt"></span>')
        +'</li>');
    }
    list.innerHTML=rows.join('');
    list.scrollTop=list.scrollHeight;
  }
  $('#moveCount').textContent=G.moves.length;
}

function renderAll(){
  renderPieces();
  renderHints();
  renderStatus();
  renderLog();
}

/* ------------------------------------------------------------------ *
 * Moves
 * ------------------------------------------------------------------ */
function pointFromEvent(ev){
  const r=$('#board').getBoundingClientRect();
  let x=Math.floor((ev.clientX-r.left)/r.width*8);
  let y=Math.floor((ev.clientY-r.top)/r.height*8);
  x=Math.max(0,Math.min(7,x));
  y=Math.max(0,Math.min(7,y));
  if(flipped()){ x=7-x; y=7-y; }
  return y*8+x;
}

function illegalReason(from,to){
  const st=G.st;
  const p=st.cells[from], q=st.cells[to];
  if(!p) return t('illegal.noPiece');
  if(p.c!==st.turn) return t('illegal.notYours');
  if(q && q.c===p.c) return t('illegal.ownPiece');
  const pseudo=pseudoMoves(st).filter(function(m){ return m.from===from && m.to===to; });
  if(!pseudo.length){
    if(p.t==='p'){
      const dir = p.c==='white' ? -1 : 1;
      const dx=to%8-from%8, dy=(to/8|0)-(from/8|0);
      if(dy===dir && !dx && st.cells[to]) return t('illegal.pawnStraight');
      if(dx && dy===dir && !st.cells[to] && to!==st.ep) return t('illegal.pawnDiag');
    }
    return t('illegal.pieceMove',{piece:t('piece.'+p.t)});
  }
  if(inCheck(G.st,st.turn)) return t('illegal.inCheck');
  return t('illegal.leavesKing');
}

function rejectBounce(from,to){
  const p=G.st.cells[from];
  if(!p) return;
  const el=pieceEls.get(p.id);
  if(!el) return;
  const a=disp(from), b=disp(to);
  el.style.setProperty('--x',b.x);
  el.style.setProperty('--y',b.y);
  setTimeout(function(){
    el.style.setProperty('--x',a.x);
    el.style.setProperty('--y',a.y);
    el.classList.add('shake');
    setTimeout(function(){ el.classList.remove('shake'); },360);
  },140);
}

function attemptMove(from,to){
  if(from===to) return;
  const target=G.st.cells[to];
  if(target && target.c===G.st.turn){ G.selected=to; renderPieces(); renderHints(); return; }
  const options=legalMoves(G.st).filter(function(m){ return m.from===from && m.to===to; });
  if(!options.length){
    const reason=illegalReason(from,to);
    rejectBounce(from,to);
    toast(t('toast.illegal',{reason:reason}));
    G.selected=-1;
    renderPieces(); renderHints(); renderStatus();
    return;
  }
  /* Same from/to can yield four promotions; ask before committing one. */
  if(options.length>1 && options[0].promo){
    G.promo={from:from,to:to,options:options};
    G.selected=-1;
    renderPieces(); renderHints();
    openPromo();
    return;
  }
  commitMove(options[0]);
}

function commitMove(mv){
  const st=G.st;
  const piece=st.cells[mv.from];
  const text=moveText(st,mv);
  const undo=applyMove(st,mv);
  G.moves.push({text:text,piece:{t:piece.t,c:piece.c},undo:undo,from:mv.from,to:mv.to});
  G.last={from:mv.from,to:mv.to};
  G.selected=-1;
  G.note='';
  renderAll();
  finishTurn();
}

function finishTurn(){
  const moves=legalMoves(G.st);
  if(!moves.length){
    if(inCheck(G.st,G.st.turn)) endGame('checkmate');
    else endGame('stalemate');
    return;
  }
  if(G.st.half>=100){ endGame('fifty'); return; }
  if(inCheck(G.st,G.st.turn)) G.note=t('note.check');
  renderStatus();
  maybeAI();
}

function endGame(result){
  const stuck=G.st.turn;
  G.over=true;
  G.thinking=false;
  G.result=result;
  G.selected=-1;
  G.winner = (result==='checkmate') ? other(stuck) : null;
  renderAll();

  const winnerName=t(G.winner==='white'?'color.white':'color.black');
  const stuckName=t(stuck==='white'?'color.white':'color.black');
  const moveNo=Math.ceil(G.moves.length/2);
  let kicker=t('end.kicker.draw'), headline, body;
  if(result==='checkmate'){
    kicker=t('end.kicker.checkmate');
    headline=(G.winner===G.player?t('result.youWin'):t('result.aiWin'));
    body=t('end.body.checkmate',{n:moveNo,winner:winnerName});
  }else if(result==='stalemate'){
    kicker=t('end.kicker.stalemate');
    headline=t('result.draw');
    body=t('end.body.stalemate',{n:moveNo,stuck:stuckName});
  }else if(result==='fifty'){
    kicker=t('end.kicker.fifty');
    headline=t('result.draw');
    body=t('end.body.fifty');
  }else{
    kicker=t('end.kicker.draw');
    headline=t('result.draw');
    body=t('end.body.draw');
  }

  $('#endKicker').textContent=kicker;
  $('#endHeadline').textContent=headline;
  $('#endBody').textContent=body;
  $('#endDialog').hidden=false;
  $('#endClose').focus();
}

/* ------------------------------------------------------------------ *
 * Pointer input: drag or tap
 * ------------------------------------------------------------------ */
let dragState=null;

function boardPointerDown(ev){
  if(!G.started || G.over || G.promo) return;
  if(ev.button!=null && ev.button>0) return;
  if(G.thinking || G.st.turn!==G.player){
    toast(t('toast.waitAI'));
    return;
  }
  const i=pointFromEvent(ev);
  const p=G.st.cells[i];
  dragState={from:-1,id:null,x:ev.clientX,y:ev.clientY,moved:false,wasSelected:false};
  if(p && p.c===G.st.turn){
    dragState.from=i;
    dragState.id=p.id;
    dragState.wasSelected=(G.selected===i);
    if(!dragState.wasSelected){ G.selected=i; renderPieces(); renderHints(); }
    const board=$('#board');
    if(board.setPointerCapture){ try{ board.setPointerCapture(ev.pointerId); }catch(e){} }
    if(ev.cancelable) ev.preventDefault();
  }else if(G.selected<0 && p){
    toast(t('toast.aiPiece'));
  }
}

function boardPointerMove(ev){
  const d=dragState;
  if(!d || d.from<0) return;
  const dx=ev.clientX-d.x, dy=ev.clientY-d.y;
  if(!d.moved && Math.abs(dx)+Math.abs(dy)<6) return;
  d.moved=true;
  const el=pieceEls.get(d.id);
  if(!el) return;
  const r=$('#board').getBoundingClientRect();
  const home=disp(d.from);
  const cx=r.left+(home.x+0.5)*r.width/8;
  const cy=r.top+(home.y+0.5)*r.height/8;
  el.classList.add('dragging');
  el.style.transform='translate(-50%,-50%) translate('+(ev.clientX-cx)+'px,'+(ev.clientY-cy)+'px) scale(1.08)';
  if(ev.cancelable) ev.preventDefault();
}

function boardPointerUp(ev){
  const d=dragState;
  dragState=null;
  if(!d) return;
  const el=d.id ? pieceEls.get(d.id) : null;
  if(el){ el.classList.remove('dragging'); el.style.transform=''; }
  if(!G.started || G.over || G.promo || G.thinking || G.st.turn!==G.player) return;
  const to=pointFromEvent(ev);
  if(d.from>=0){
    if(d.moved){
      if(to!==d.from) attemptMove(d.from,to);
      return;
    }
    if(d.wasSelected){ G.selected=-1; renderPieces(); renderHints(); }
    return;
  }
  if(G.selected>=0){ attemptMove(G.selected,to); return; }
}

function boardPointerCancel(){
  const d=dragState;
  dragState=null;
  if(!d || !d.id) return;
  const el=pieceEls.get(d.id);
  if(el){ el.classList.remove('dragging'); el.style.transform=''; }
  G.selected=-1;
  renderPieces(); renderHints();
}

/* ------------------------------------------------------------------ *
 * Promotion picker
 * ------------------------------------------------------------------ */
function openPromo(){
  $('#promoSheet').hidden=false;
}
function choosePromo(type){
  const p=G.promo;
  $('#promoSheet').hidden=true;
  if(!p) return;
  G.promo=null;
  let mv=null;
  for(let k=0;k<p.options.length;k++){
    if(p.options[k].promo===type){ mv=p.options[k]; break; }
  }
  if(!mv) mv=p.options[0];
  G.selected=-1;
  commitMove(mv);
}
function cancelPromo(){
  $('#promoSheet').hidden=true;
  G.promo=null;
  G.selected=-1;
  renderPieces(); renderHints(); renderStatus();
}

/* ------------------------------------------------------------------ *
 * AI
 * ------------------------------------------------------------------ */
function maybeAI(){
  if(!G.started || G.over || G.thinking) return;
  if(G.st.turn===G.player) return;
  clearTimeout(aiTimer);
  aiTimer=setTimeout(function(){ aiMove(); },420);
}

async function aiMove(){
  if(!G.started || G.over || G.thinking || G.st.turn===G.player) return;
  let legal=legalMoves(G.st);
  if(!legal.length){
    endGame(inCheck(G.st,G.st.turn)?'checkmate':'stalemate');
    return;
  }

  G.thinking=true;
  G.note='';
  renderStatus();

  const started=performance.now();
  let mv=null, note='';

  if(modelReady()){
    try{
      const reply=await requestModelMove(legal);
      if(reply){ mv=reply.mv; note=reply.thought||''; }
      else{
        G.note=t('ai.noLegal');
        toast(t('toast.aiIllegal'));
      }
    }catch(err){
      G.note=t('ai.endpointErr',{err:describeFetchError(err)});
      toast(t('toast.aiFail',{err:describeFetchError(err)}));
    }
  }

  if(!mv){
    G.note=G.note||t('ai.engineChoosing');
    renderStatus();
    await sleep(50);
    mv=searchMove(G.st,650);
  }

  /* Keep a minimum apparent think time even when the fallback returns instantly. */
  const wait=Math.max(0,540-(performance.now()-started));
  if(wait>0) await sleep(wait);

  legal=legalMoves(G.st);
  let chosen=null;
  /* A model reply without a promo letter is treated as queen before validation. */
  for(let k=0;k<legal.length;k++){
    if(mv && legal[k].from===mv.from && legal[k].to===mv.to && (mv.promo||'q')===(legal[k].promo||'q')){ chosen=legal[k]; break; }
  }
  G.thinking=false;
  if(!chosen){
    G.note=t('ai.rejected');
    renderStatus();
    chosen=searchMove(G.st,500) || legal[0];
    if(!chosen){ endGame(inCheck(G.st,G.st.turn)?'checkmate':'stalemate'); return; }
  }
  G.thought=note||G.thought;
  G.note='';
  commitMove(chosen);
}

/* ------------------------------------------------------------------ *
 * Asking the model
 * ------------------------------------------------------------------ */
const AI_SYSTEM=[
  'You are a strong international chess player.',
  'Rules: castling requires the king and rook to be unmoved, the path clear, and the king not in check nor passing through an attacked square; en passant captures the pawn beside you after its double step; a pawn reaching the last rank promotes to queen, rook, bishop or knight.',
  'You will be given the position as FEN, the move history, and the complete list of legal moves in coordinate notation (for example e2e4, e7e8q for a promotion). Choose one move from that list and copy it verbatim.',
  'Reply with one JSON object and nothing else: {"move":"<from><to>","thought":"<12 words at most>"}'
].join('\n');

function boardText(st){
  const rows=['  +-----------------+'];
  for(let y=0;y<8;y++){
    let line=''+(8-y)+' | ';
    for(let x=0;x<8;x++){
      const p=st.cells[y*8+x];
      line += (p ? (p.c==='white'?p.t.toUpperCase():p.t) : '.')+' ';
    }
    rows.push(line+'|');
  }
  rows.push('  +-----------------+');
  rows.push('    a b c d e f g h');
  return rows.join('\n');
}

function aiPrompt(legal){
  const mine=G.st.turn==='white'?'White':'Black';
  const list=legal.map(function(m){
    return sq(m.from)+sq(m.to)+(m.promo?m.promo:'');
  }).join(' ');
  const recent=G.moves.slice(-8).map(function(m){ return m.text; }).join(' ');
  return [
    'You are playing '+mine+' and it is your turn. Move number '+(Math.floor(G.moves.length/2)+1)+'.',
    '',
    'FEN: '+toFEN(G.st),
    '',
    'POSITION — uppercase pieces are White, lowercase Black; rank 8 at the top, rank 1 at the bottom.',
    boardText(G.st),
    '',
    'RECENT MOVES: '+(recent||'(none)'),
    '',
    'LEGAL MOVES (copy exactly one of these):',
    list,
    '',
    'Weigh king safety first, then material, then piece activity.',
    'Reply with JSON only: {"move":"<from><to>","thought":"<12 words>"}'
  ].join('\n');
}

function parseMoveReply(raw){
  const s=String(raw||'').replace(/```(?:json)?/gi,'');
  let obj=null;
  const start=s.indexOf('{');
  if(start>=0){
    let depth=0, end=-1;
    for(let i=start;i<s.length;i++){
      if(s[i]==='{') depth++;
      else if(s[i]==='}'){ depth--; if(!depth){ end=i; break; } }
    }
    if(end>start){ try{ obj=JSON.parse(s.slice(start,end+1)); }catch(e){ obj=null; } }
  }
  let move=obj && (obj.move||obj.bestmove||obj.best_move);
  const thought=obj && (obj.thought||obj.reason||obj.why||'');
  if(!move){
    const m=s.match(/([a-h])\s*([1-8])\s*(?:-|–|—|>|to|→)?\s*([a-h])\s*([1-8])\s*([qrbn])?/i);
    if(m) move=m[0];
  }
  return {move:String(move||''),thought:String(thought||'').slice(0,180)};
}

function matchLegal(str,legal){
  const m=String(str||'').toLowerCase().replace(/\s+/g,'').match(/([a-h])([1-8])([a-h])([1-8])([qrbn])?/);
  if(!m) return null;
  const from=sqIndex(m[1]+m[2]);
  const to=sqIndex(m[3]+m[4]);
  const promo=m[5]||null;
  const matches=legal.filter(function(mv){
    return mv.from===from && mv.to===to && (promo ? mv.promo===promo : true);
  });
  if(!matches.length) return null;
  if(matches.length>1){
    /* Several promo variants share one SAN-looking reply; default to queen. */
    const q=matches.filter(function(mv){ return mv.promo==='q'; });
    return q.length?q[0]:matches[0];
  }
  return matches[0];
}

async function requestModelMove(legal){
  const msgs=[
    {role:'system',content:AI_SYSTEM+AI_LANG_NOTE},
    {role:'user',content:aiPrompt(legal)}
  ];
  const example=sq(legal[0].from)+sq(legal[0].to)+(legal[0].promo||'');
  for(let attempt=1;attempt<=3;attempt++){
    const raw=await chat(msgs,{temperature:Number(S.cfg.temperature),maxTokens:200});
    const parsed=parseMoveReply(raw);
    const mv=matchLegal(parsed.move,legal);
    if(mv) return {mv:mv,thought:parsed.thought};

    G.note=t('ai.attemptNote',{n:attempt,move:String(parsed.move||'no move').slice(0,18)});
    renderStatus();
    msgs.push({role:'assistant',content:String(raw).slice(0,400)});
    msgs.push({role:'user',content:'That move is illegal in this position and has been reversed. You must reply with one move copied verbatim from the LEGAL MOVES list (for example "'+example+'"). Reply with JSON only.'});
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * New game / undo
 * ------------------------------------------------------------------ */
function clearPieces(){
  pieceEls.forEach(function(el){ if(el.parentNode) el.parentNode.removeChild(el); });
  pieceEls.clear();
}

function resetBoardState(){
  clearTimeout(aiTimer);
  G.st=initialState();
  G.over=false;
  G.winner=null;
  G.result='';
  G.selected=-1;
  G.last=null;
  G.moves=[];
  G.thinking=false;
  G.note='';
  G.thought='';
  G.promo=null;
  $('#endDialog').hidden=true;
  $('#promoSheet').hidden=true;
}

function resetToStart(){
  resetBoardState();
  G.started=false;
  G.player='white';
  clearPieces();
  drawSquares();
  $('#startOverlay').hidden=false;
  renderAll();
}

function startGame(playerSide){
  resetBoardState();
  G.player=playerSide;
  G.started=true;
  clearPieces();
  drawSquares();
  $('#startOverlay').hidden=true;
  renderAll();
  if(G.st.turn!==G.player) maybeAI();
}

function undo(){
  if(!G.started || G.thinking || !G.moves.length) return;
  clearTimeout(aiTimer);
  let count=0;
  if(S.cfg.undoAi){
    G.moves.pop().undo();
    count=1;
  }else{
    do{
      G.moves.pop().undo();
      count++;
    } while(G.moves.length && G.st.turn!==G.player);
  }
  const last=G.moves[G.moves.length-1];
  G.last=last ? {from:last.from,to:last.to} : null;
  G.over=false;
  G.winner=null;
  G.result='';
  G.selected=-1;
  G.note='';
  G.thought='';
  G.promo=null;
  $('#endDialog').hidden=true;
  $('#promoSheet').hidden=true;
  renderAll();
  toast(count>1 ? t('toast.roundBack') : (G.st.turn===G.player ? t('toast.moveBack') : t('toast.aiBack')));
  if(G.st.turn!==G.player) maybeAI();
}

/* ------------------------------------------------------------------ *
 * Toast & settings
 * ------------------------------------------------------------------ */
let toastTimer=null;
function toast(msg,ms){
  const el=$('#toast');
  el.textContent=msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer=setTimeout(function(){ el.classList.remove('show'); },ms||2800);
}

function syncAiLabels(){
  const ready=modelReady();
  const name=ready ? String(S.cfg.model||'AI') : t('ai.statusLocal');
  $('#statusText').textContent=name;
  $('#statusPill').classList.toggle('on',ready);
  $('#statusPill').hidden=!ready;
  $('#settingsBtn').hidden=!ready;
  $('#connectBtn').hidden=ready;
  $('#aiBadge').textContent=ready?t('ai.badgeModel'):t('ai.badgeLocal');
  $('#aiLine').textContent=ready
    ? t('ai.lineModel',{name:name})
    : t('ai.lineLocal');
}

function openSettings(){
  $('#cfgUrl').value=S.cfg.baseUrl||'';
  $('#cfgKey').value=S.cfg.apiKey||'';
  $('#cfgModel').value=S.cfg.model||'';
  $('#cfgTemp').value=String(S.cfg.temperature);
  $('#cfgTempVal').textContent=Number(S.cfg.temperature).toFixed(2);
  $('#cfgResolved').textContent=resolveEndpoint(S.cfg.baseUrl)||'—';
  $('#cfgUndoAi').checked=!!S.cfg.undoAi;
  $('#testResult').textContent='';
  $('#testResult').className='testResult';
  $('#modelChips').hidden=true;
  $('#modelChips').innerHTML='';
  $('#cfgKey').type='password';
  $('#toggleKey').textContent=t('settings.show');
  $('#settingsSheet').hidden=false;
}
function closeSettings(){ $('#settingsSheet').hidden=true; }

function saveSettings(){
  S.cfg={
    baseUrl:$('#cfgUrl').value.trim()||DEFAULT_CFG.baseUrl,
    apiKey:$('#cfgKey').value,
    model:$('#cfgModel').value.trim()||DEFAULT_CFG.model,
    temperature:Number($('#cfgTemp').value),
    undoAi:$('#cfgUndoAi').checked
  };
  saveCfg();
  syncAiLabels();
  closeSettings();
  toast(modelReady() ? t('toast.savedAI',{model:S.cfg.model}) : t('toast.savedLocal'));
}

async function testConnection(){
  const btn=$('#testConn'), out=$('#testResult');
  const cfg={baseUrl:$('#cfgUrl').value.trim(),apiKey:$('#cfgKey').value,model:$('#cfgModel').value.trim(),temperature:0.2};
  if(!cfg.baseUrl || !cfg.model){
    out.textContent=t('settings.testNeedBoth');
    out.className='testResult bad';
    return;
  }
  const prev=Object.assign({},S.cfg);
  S.cfg=cfg;
  btn.disabled=true;
  out.textContent=t('settings.testing');
  out.className='testResult';
  try{
    await chat([{role:'user',content:'Reply with the single word: ready'}],{maxTokens:12,temperature:0});
    out.textContent=t('settings.connected');
    out.className='testResult ok';
  }catch(err){
    out.textContent=describeFetchError(err);
    out.className='testResult bad';
  }finally{
    S.cfg=prev;
    btn.disabled=false;
  }
}

async function fetchModels(){
  const btn=$('#fetchModels'), box=$('#modelChips');
  btn.disabled=true;
  try{
    const res=await fetch(modelsEndpoint(),{headers:authHeaders(S.cfg)});
    if(!res.ok) throw new Error(t('err.requestFailed',{status:res.status}));
    const data=await res.json();
    const ids=(data && data.data ? data.data : []).map(function(m){ return m && m.id; }).filter(Boolean).slice(0,60);
    if(!ids.length){ toast(t('toast.noModels')); return; }
    box.innerHTML=ids.map(function(id){ return '<button type="button" data-model="'+esc(id)+'">'+esc(id)+'</button>'; }).join('');
    box.hidden=false;
    $$('#modelChips button').forEach(function(b){ b.onclick=function(){ $('#cfgModel').value=b.dataset.model; }; });
  }catch(err){
    toast(describeFetchError(err));
  }finally{
    btn.disabled=false;
  }
}

/* ------------------------------------------------------------------ *
 * Wiring & boot
 * ------------------------------------------------------------------ */
function wire(){
  $('#settingsBtn').onclick=openSettings;
  $('#connectBtn').onclick=openSettings;
  $('#statusPill').onclick=openSettings;
  $('#aiSettingsBtn').onclick=openSettings;
  $('#newBtn').onclick=resetToStart;
  $('#undoBtn').onclick=undo;
  const board=$('#board');
  board.addEventListener('pointerdown',boardPointerDown);
  board.addEventListener('pointermove',boardPointerMove);
  board.addEventListener('pointerup',boardPointerUp);
  board.addEventListener('pointercancel',boardPointerCancel);
  $$('[data-close-settings]').forEach(function(b){ b.onclick=closeSettings; });
  $('#settingsForm').addEventListener('submit',function(ev){ ev.preventDefault(); saveSettings(); });
  $('#toggleKey').onclick=function(){
    const k=$('#cfgKey');
    k.type = k.type==='password' ? 'text' : 'password';
    $('#toggleKey').textContent = k.type==='password' ? t('settings.show') : t('settings.hide');
  };
  $('#cfgTemp').oninput=function(){ $('#cfgTempVal').textContent=Number($('#cfgTemp').value).toFixed(2); };
  $('#cfgUrl').oninput=function(){ $('#cfgResolved').textContent=resolveEndpoint($('#cfgUrl').value)||'—'; };
  $('#testConn').onclick=testConnection;
  $('#fetchModels').onclick=fetchModels;
  $$('.startBtns [data-first]').forEach(function(b){
    b.onclick=function(){ startGame(b.dataset.first==='ai' ? 'black' : 'white'); };
  });
  $$('.promoBtns button').forEach(function(b){ b.onclick=function(){ choosePromo(b.dataset.promo); }; });
  $$('[data-cancel-promo]').forEach(function(b){ b.onclick=cancelPromo; });
  $('#endClose').onclick=function(){ $('#endDialog').hidden=true; };
  $('#endNew').onclick=function(){ $('#endDialog').hidden=true; resetToStart(); };
  $$('[data-close-end]').forEach(function(b){ b.onclick=function(){ $('#endDialog').hidden=true; }; });
  document.addEventListener('keydown',function(ev){
    if(ev.key!=='Escape') return;
    if(!$('#promoSheet').hidden){ cancelPromo(); return; }
    if(!$('#settingsSheet').hidden){ closeSettings(); return; }
    if(!$('#endDialog').hidden){ $('#endDialog').hidden=true; }
  });
}

loadCfg();
drawSquares();
syncAiLabels();
wire();
resetToStart();


  /* ---------- Language selector ---------- */
  // Each language is a separate HTML file; picking one navigates to it.
  const langSelect = document.getElementById('langSelect');
  if (langSelect) {
    const langBtn = langSelect.querySelector('.lang-btn');
    const langMenu = langSelect.querySelector('.lang-menu');
    const langItems = [...langMenu.querySelectorAll('li')];
    const langFull = langBtn.querySelector('.lang-full');
    const langCode = langBtn.querySelector('.lang-code');
    const curFile = location.pathname.split('/').pop() || 'index.html';
    const markLang = () => {
      langItems.forEach(li => {
        const on = li.dataset.value === curFile;
        li.setAttribute('aria-selected', on ? 'true' : 'false');
        if (on) { langFull.textContent = li.dataset.full; langCode.textContent = li.dataset.code; }
      });
    };
    const closeLang = () => { langMenu.hidden = true; langBtn.setAttribute('aria-expanded', 'false'); };
    markLang();
    langBtn.addEventListener('click', e => {
      e.stopPropagation();
      const open = langMenu.hidden;
      langMenu.hidden = !open;
      langBtn.setAttribute('aria-expanded', String(open));
    });
    langItems.forEach(li => li.addEventListener('click', () => { location.href = li.dataset.value; }));
    document.addEventListener('click', e => { if (!langSelect.contains(e.target)) closeLang(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeLang(); });
  }

  /* ---------- Share ---------- */
  async function sharePage(){
    const data = { title: document.title, url: location.href };
    try {
      if (navigator.share) { await navigator.share(data); }
      else {
        await navigator.clipboard.writeText(location.href);
        toast(t('nav.copied'));
      }
    } catch (e) {}
  }
  const shareBtn = document.getElementById('shareBtn');
  if (shareBtn) shareBtn.addEventListener('click', sharePage);
  const footShare = document.getElementById('footShare');
  if (footShare) footShare.addEventListener('click', sharePage);

  /* ---------- Contact dialog ---------- */
  const contactSheet = document.getElementById('contactSheet');
  const contactForm = document.getElementById('contactForm');
  const contactStatus = document.getElementById('contactStatus');
  const cfSend = document.getElementById('cfSend');
  function closeContact(){ if (contactSheet) contactSheet.hidden = true; }
  $$('[data-contact-open]').forEach(function(btn){
    btn.addEventListener('click', function(){
      if (!contactSheet) return;
      contactStatus.hidden = true; contactStatus.textContent = '';
      contactStatus.className = 'cStatus';
      contactSheet.hidden = false;
      const n = document.getElementById('cfName'); if (n) n.focus();
    });
  });
  $$('[data-close-contact]').forEach(function(el){ el.addEventListener('click', closeContact); });
  document.addEventListener('keydown', function(ev){
    if (ev.key === 'Escape' && contactSheet && !contactSheet.hidden) closeContact();
  });
  if (contactForm) contactForm.addEventListener('submit', async function(ev){
    ev.preventDefault();
    if (cfSend.disabled) return;
    function status(msg, ok){
      contactStatus.hidden = false;
      contactStatus.textContent = msg;
      contactStatus.className = 'cStatus ' + (ok ? 'ok' : 'err');
    }
    const name = document.getElementById('cfName').value.trim();
    const email = document.getElementById('cfEmail').value.trim();
    const message = document.getElementById('cfMessage').value.trim();
    if (!name) { status(t('contact.errName'), false); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { status(t('contact.errEmail'), false); return; }
    if (message.length < 10) { status(t('contact.errMessage'), false); return; }
    cfSend.disabled = true;
    const sendLabel = cfSend.querySelector('span');
    const oldLabel = sendLabel ? sendLabel.textContent : '';
    if (sendLabel) sendLabel.textContent = t('contact.sending');
    try {
      const body = new URLSearchParams({
        name: name, email: email, message: message,
        website: contactForm.querySelector('[name="website"]').value || ''
      });
      const res = await fetch('https://jctansg.alwaysdata.net/contact/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: body
      });
      const data = await res.json().catch(function(){ return {}; });
      if (res.ok && data.ok) {
        contactForm.reset();
        status(t('contact.success'), true);
        setTimeout(closeContact, 2200);
      } else {
        status(t('contact.error'), false);
      }
    } catch (e) {
      status(t('contact.error'), false);
    } finally {
      cfSend.disabled = false;
      if (sendLabel) sendLabel.textContent = oldLabel;
    }
  });
})();
