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

// IIFE keeps all game/app internals private to this module.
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
/**
 * Assign a unique id to a piece for DOM element reuse across renders.
 * @returns {string} id like 'p1'
 */
function nid(){ return 'p'+(++pieceSeq); }
/**
 * Opposite color.
 * @param {string} c - 'white' | 'black'
 * @returns {string}
 */
function other(c){ return c==='white'?'black':'white'; }
/**
 * Whether a board index is inside the 8×8 grid.
 * @param {number} x - file 0–7
 * @param {number} y - rank-row 0–7 (row 0 = rank 8)
 * @returns {boolean}
 */
function onBoard(x,y){ return x>=0&&x<8&&y>=0&&y<8; }
/**
 * Board index → algebraic coordinate ('e4').
 * @param {number} i - cell index 0–63
 * @returns {string}
 */
function sq(i){ return FILES[i%8]+(8-((i/8)|0)); }
/**
 * Algebraic coordinate → board index; returns NaN inputs for malformed squares.
 * @param {string} s - e.g. 'e4'
 * @returns {number} cell index 0–63
 */
function sqIndex(s){ const x=FILES.indexOf(s[0]), y=8-Number(s[1]); return y*8+x; }
/**
 * Build the initial 64-cell array by parsing the piece-placement field of START_FEN.
 * @returns {Array<object|null>} cells indexed 0–63, each {t,c,id} or null
 */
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

/**
 * Fresh game state: starting position, White to move, all castling rights, no en passant.
 * @returns {object} mutable state {cells,turn,ep,castle,half}
 */
function initialState(){
  return {cells:initialCells(),turn:'white',ep:-1,castle:{wk:true,wq:true,bk:true,bq:true},half:0};
}

/**
 * Locate a color's king.
 * @param {object} st - game state
 * @param {string} color - 'white' | 'black'
 * @returns {number} cell index, or -1 if absent
 */
function kingSquare(st,color){
  for(let i=0;i<64;i++){
    const p=st.cells[i];
    if(p && p.t==='k' && p.c===color) return i;
  }
  return -1;
}

/**
 * Whether cell i is attacked by color `by`. Sliding rays stop at the first
 * occupied square; that blocker may itself be the attacker.
 * @param {object} st - game state
 * @param {number} i - target cell index
 * @param {string} by - attacking color
 * @returns {boolean}
 */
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

/**
 * Whether `color`'s king is currently in check.
 * @param {object} st - game state
 * @param {string} color - side to test
 * @returns {boolean} true also when the king is missing (treat as check)
 */
function inCheck(st,color){
  const k=kingSquare(st,color);
  if(k<0) return true;
  return isAttacked(st,k,other(color));
}

/**
 * Append a pawn move to `out`, expanding into four promotion variants on the last rank.
 * @param {Array} out - move list being built
 * @param {number} from - source cell index
 * @param {number} to - destination cell index
 * @param {boolean} promo - destination is the promotion rank
 */
function pushPawn(out,from,to,promo){
  if(promo){ out.push({from:from,to:to,promo:'q'}); out.push({from:from,to:to,promo:'r'}); out.push({from:from,to:to,promo:'b'}); out.push({from:from,to:to,promo:'n'}); }
  else out.push({from:from,to:to});
}

/**
 * All moves ignoring whether they leave the mover's king in check.
 * Castling checks only king transit squares here; legalMoves verifies the destination too.
 * @param {object} st - game state (uses st.turn as the moving side)
 * @returns {Array<{from:number,to:number,promo?:string,ep?:boolean,castle?:string}>}
 */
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

/**
 * Mutate st to play mv; returns an undo() closure so search can try moves cheaply.
 * Handles en passant capture, castling rook relocation, castling-rights
 * revocation, ep midpoint, and the halfmove clock.
 * @param {object} st - game state, mutated in place
 * @param {object} mv - move from legalMoves/pseudoMoves
 * @returns {function} undo — restores st exactly; call before the next applyMove
 */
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

  /**
   * Restore st to its pre-move snapshot (cells, castle rights, ep, clocks, turn).
   * @returns {void}
   */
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

/**
 * Moves that keep the mover's king safe — each pseudo move is applied,
 * tested with inCheck, then undone.
 * @param {object} st - game state
 * @returns {Array<object>} legal moves for st.turn
 */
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

/**
 * Serialize state to FEN (fullmove number fixed at 1 — only used for AI prompts).
 * @param {object} st - game state
 * @returns {string} FEN string
 */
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

/**
 * Static evaluation from st.turn's perspective: material + piece-square tables.
 * @param {object} st - game state
 * @returns {number} centipawn-ish score, positive = good for side to move
 */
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

/**
 * Sort moves best-first in place by MVV-LVA-ish heuristic score.
 * @param {object} st - game state
 * @param {Array} moves - moves to sort (mutated)
 * @returns {Array} same array, sorted
 */
function orderMoves(st,moves){
  moves.sort(function(a,b){
    return scoreMove(st,b)-scoreMove(st,a);
  });
  return moves;
}
/**
 * Cheap move-ordering score: prefer captures of valuable pieces with cheap attackers.
 * @param {object} st - game state
 * @param {object} mv - move to score
 * @returns {number} higher = try earlier
 */
function scoreMove(st,mv){
  /* Cheap MVV-LVA: prefer taking valuable pieces with cheap attackers. */
  let s=0;
  const victim=st.cells[mv.to];
  if(victim) s+=VAL[victim.t]*10 - VAL[st.cells[mv.from].t];
  if(mv.promo) s+=VAL[mv.promo]+500;
  if(mv.ep) s+=100;
  return s;
}

/**
 * Quiescence search: only forcing moves (captures/promotions/ep) so quiet
 * positions are not misevaluated at the horizon. Depth cap qd>=3.
 * @param {object} st - game state, mutated/restored via applyMove
 * @param {number} alpha - alpha bound
 * @param {number} beta - beta bound
 * @param {object} ctx - search context {nodes,stop,deadline}
 * @param {number} qd - quiescence depth so far
 * @returns {number} score from st.turn's perspective
 */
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

/**
 * Alpha-beta negamax with quiescence at the leaves. Subtracting ply makes a
 * mate in fewer moves score better than a slower mate.
 * @param {object} st - game state, mutated/restored via applyMove
 * @param {number} depth - remaining plies; <=0 hands off to quiesce
 * @param {number} alpha - alpha bound
 * @param {number} beta - beta bound
 * @param {object} ctx - search context {nodes,stop,deadline}
 * @param {number} ply - current ply from root
 * @returns {number} score from st.turn's perspective; ±MATE∓ply on mate/stalemate
 */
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

/**
 * Iterative-deepening root search within a time budget. Re-searches root moves
 * each depth; keeps only a fully completed iteration's winner.
 * @param {object} st - game state (not mutated on return)
 * @param {number} budgetMs - wall-clock budget (~650 default)
 * @returns {object|null} best root move, or null if no legal moves
 */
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
/**
 * First element matching a CSS selector.
 * @param {string} s - selector
 * @param {Element} [r] - root (default document)
 * @returns {Element|null}
 */
const $=(s,r)=>(r||document).querySelector(s);
/**
 * All elements matching a CSS selector, as an array.
 * @param {string} s - selector
 * @param {Element} [r] - root (default document)
 * @returns {Array<Element>}
 */
const $$=(s,r)=>Array.from((r||document).querySelectorAll(s));
/**
 * HTML-escape a value for safe interpolation into markup.
 * @param {*} s - value to escape (null/undefined become empty string)
 * @returns {string} escaped HTML-safe string
 */
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
/**
 * Promise-based delay.
 * @param {number} ms - milliseconds
 * @returns {Promise<void>}
 */
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

const LS_KEY='chess-ai';
const DEFAULT_CFG={baseUrl:'',apiKey:'',model:'',temperature:0.3,undoAi:false};
const S={cfg:Object.assign({},DEFAULT_CFG)};

/**
 * Persist S.cfg to localStorage.
 * Side effect: writes LS_KEY; silently ignores quota/serialization errors.
 */
function saveCfg(){ try{ localStorage.setItem(LS_KEY,JSON.stringify({cfg:S.cfg})); }catch(e){} }
/**
 * Restore S.cfg from localStorage, merged over DEFAULT_CFG so new fields get defaults.
 * Side effect: may overwrite S.cfg; bad JSON is ignored.
 */
function loadCfg(){
  let d=null;
  try{ d=JSON.parse(localStorage.getItem(LS_KEY)||'null'); }catch(e){ d=null; }
  if(d && d.cfg) S.cfg=Object.assign({},DEFAULT_CFG,d.cfg);
}
/**
 * Whether the configured endpoint can be used right now.
 * Custom endpoints may be keyless; only OpenAI's hosted API requires a bearer key.
 * @returns {boolean}
 */
function modelReady(){
  const c=S.cfg;
  if(!String(c.baseUrl||'').trim() || !String(c.model||'').trim()) return false;
  if(c.apiKey && c.apiKey.trim()) return true;
  return !/api\.openai\.com/i.test(c.baseUrl);
}
/**
 * Normalize a user-entered base URL into a full /chat/completions endpoint.
 * Accepts a bare host, an API-version suffix, or an already-complete URL.
 * @param {string} raw - configured base URL
 * @returns {string} resolved endpoint URL, or '' when empty
 */
function resolveEndpoint(raw){
  let u=String(raw||'').trim().replace(/\s+/g,'');
  if(!u) return '';
  u=u.replace(/\/+$/,'');
  if(/\/chat\/completions$/i.test(u)) return u;
  if(/\/v\d+[a-z0-9]*$/i.test(u)) return u+'/chat/completions';
  return u+'/v1/chat/completions';
}
/**
 * Derive the /models endpoint from the configured chat endpoint.
 * @returns {string} URL for listing models ('' if no base URL)
 */
function modelsEndpoint(){ return resolveEndpoint(S.cfg.baseUrl).replace(/\/chat\/completions$/i,'')+'/models'; }
/**
 * Build request headers for a chat/models call, adding a bearer token when configured.
 * @param {object} cfg - {apiKey, ...}
 * @returns {object} headers object
 */
function authHeaders(cfg){
  const h={'Content-Type':'application/json'};
  if(cfg.apiKey && cfg.apiKey.trim()) h.Authorization='Bearer '+cfg.apiKey.trim();
  return h;
}
/**
 * Map a fetch failure to a localized, user-readable message.
 * @param {*} err - thrown error (may carry .status from chat())
 * @returns {string} localized error text
 */
function describeFetchError(err){
  if(err && err.name==='AbortError') return t('err.timeout');
  if(err && err.status) return err.message;
  if(err instanceof TypeError) return t('err.unreachable');
  return (err && err.message) || t('err.generic');
}

/**
 * POST a chat-completions request to the configured OpenAI-compatible endpoint.
 * Aborts after 25s; extracts text content (handles array-of-parts replies).
 * @param {Array<{role:string,content:string}>} messages - chat messages
 * @param {object} [opts] - {temperature, maxTokens} overrides
 * @returns {Promise<string>} assistant message text (trimmed, non-empty)
 * @throws {Error} localized message on missing URL, network failure, HTTP error, non-JSON, or empty reply
 */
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
  const timer=ctrl ? setTimeout(function(){ ctrl.abort(); },25000) : null; // 25s cap keeps a hung endpoint from stalling the game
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

/**
 * Whether the human plays Black (board is displayed mirrored).
 * @returns {boolean}
 */
function flipped(){ return G.player==='black'; }
/**
 * Map a game board index to display coordinates; mirrors both axes for Black.
 * Game coordinates stay fixed; only the display mirrors.
 * @param {number} i - cell index 0–63
 * @returns {{x:number,y:number}} display file/rank 0–7
 */
function disp(i){
  const x=i%8, y=(i/8)|0;
  return flipped() ? {x:7-x,y:7-y} : {x:x,y:y};
}

/* ------------------------------------------------------------------ *
 * Board furniture
 * ------------------------------------------------------------------ */
/**
 * Rebuild the 64 square divs (with file/rank coordinate labels) in the
 * currently displayed orientation. Called on boot and when the player color changes.
 * Side effect: replaces #squares innerHTML.
 */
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

/**
 * Reconcile #pieces DOM with G.st.cells: create/move/remove piece elements,
 * toggle selection and check-highlight classes. Removed pieces get a fade-out.
 * Side effect: mutates DOM and pieceEls map.
 */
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
      (function(node){ setTimeout(function(){ node.classList.remove('enter'); },320); })(el); // 'enter' class drives the spawn animation; cleared after it ends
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
    setTimeout(function(){ if(el.parentNode) el.parentNode.removeChild(el); pieceEls.delete(pair[0]); },300); // matches the .dead fade-out duration
  });
}

/**
 * Redraw move hints: last-move markers plus legal-destination dots/captures
 * for the selected square (only on the human's turn).
 * Side effect: replaces #shade and #hints innerHTML.
 */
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

/**
 * Update turn chip/dot, check badge, hint line, AI note/thought box, and
 * undo/board interactivity flags from current G state.
 * Side effect: writes text/classes/disabled on several DOM nodes.
 */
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

/**
 * Coordinate-notation text for the move log ('e2e4', 'O-O', 'e7e8=Q').
 * @param {object} st - state before the move
 * @param {object} mv - the move
 * @returns {string}
 */
function moveText(st,mv){
  if(mv.castle) return mv.castle==='k'?'O-O':'O-O-O';
  const cap=st.cells[mv.to] || mv.ep;
  return sq(mv.from)+(cap?'×':'–')+sq(mv.to)+(mv.promo?'='+mv.promo.toUpperCase():'');
}

/**
 * Rebuild the move-history list (two plies per row) and the move counter.
 * Side effect: replaces #moveList innerHTML; scrolls to bottom.
 */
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

/**
 * Full UI refresh: pieces, hints, status, and move log.
 */
function renderAll(){
  renderPieces();
  renderHints();
  renderStatus();
  renderLog();
}

/* ------------------------------------------------------------------ *
 * Moves
 * ------------------------------------------------------------------ */
/**
 * Convert a pointer event position to a board cell index, correcting for
 * board-rect offset and the Black-player display mirror.
 * @param {PointerEvent} ev - event with clientX/clientY
 * @returns {number} cell index 0–63
 */
function pointFromEvent(ev){
  const r=$('#board').getBoundingClientRect();
  let x=Math.floor((ev.clientX-r.left)/r.width*8);
  let y=Math.floor((ev.clientY-r.top)/r.height*8);
  x=Math.max(0,Math.min(7,x));
  y=Math.max(0,Math.min(7,y));
  if(flipped()){ x=7-x; y=7-y; }
  return y*8+x;
}

/**
 * Localized reason a from→to attempt is not a legal move (for the toast).
 * @param {number} from - source cell index
 * @param {number} to - target cell index
 * @returns {string} localized explanation
 */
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

/**
 * Animate a rejected move: piece hops toward target then springs back with a shake.
 * @param {number} from - source cell index
 * @param {number} to - attempted target cell index
 */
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

/**
 * Try to play a human move from→to: handles own-piece selection, illegal-move
 * feedback, promotion disambiguation, and commit. Called on drag-release/tap.
 * @param {number} from - source cell index
 * @param {number} to - target cell index
 */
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

/**
 * Apply a confirmed move: push undo closure + log entry onto G.moves, refresh UI,
 * then hand off to finishTurn (end-of-game check / AI trigger).
 * @param {object} mv - legal move object
 */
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

/**
 * Post-move turn resolution: detect checkmate/stalemate/50-move draw,
 * note checks, then trigger the AI if it is now the model's turn.
 */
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

/**
 * End the game: set winner/result, show the end dialog with a localized
 * headline and explanation for checkmate, stalemate, or the 50-move rule.
 * @param {string} result - 'checkmate' | 'stalemate' | 'fifty'
 */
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

/**
 * Pointer-down on the board: begin a drag if the pressed piece is ours and
 * it is our turn; otherwise show a hint toast. Captures the pointer.
 * @param {PointerEvent} ev
 */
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

/**
 * Pointer-move: past a 6px threshold, translate the dragged piece element
 * under the cursor (CSS vars keep it positioned over the board).
 * @param {PointerEvent} ev
 */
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

/**
 * Pointer-up: finish the drag — commit the move to the released square, or
 * deselect on a plain tap of the already-selected piece.
 * @param {PointerEvent} ev
 */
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

/**
 * Pointer-cancel: abort an in-progress drag and clear selection.
 */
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
/**
 * Show the promotion piece picker for the pending G.promo move.
 */
function openPromo(){
  $('#promoSheet').hidden=false;
}
/**
 * Commit the pending promotion with the chosen piece type.
 * @param {string} type - 'q' | 'r' | 'b' | 'n'
 */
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
/**
 * Dismiss the promotion picker without moving; restores selection state.
 */
function cancelPromo(){
  $('#promoSheet').hidden=true;
  G.promo=null;
  G.selected=-1;
  renderPieces(); renderHints(); renderStatus();
}

/* ------------------------------------------------------------------ *
 * AI
 * ------------------------------------------------------------------ */
/**
 * Schedule the AI's move 420ms after the player's move (debounced via aiTimer).
 * No-op when game over, mid-think, or still the player's turn.
 */
function maybeAI(){
  if(!G.started || G.over || G.thinking) return;
  if(G.st.turn===G.player) return;
  clearTimeout(aiTimer);
  aiTimer=setTimeout(function(){ aiMove(); },420);
}

/**
 * Produce and play the AI's move: ask the configured model (with retries and
 * validation against legalMoves), fall back to the built-in alpha-beta engine
 * on failure or rejection, enforce a minimum think time, then commitMove.
 * Side effect: mutates G (thinking/note/thought), schedules via commitMove.
 */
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

/**
 * ASCII diagram of the position for the model prompt (rank 8 at top).
 * @param {object} st - game state
 * @returns {string} multi-line board text
 */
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

/**
 * Build the user prompt for the model: side to move, FEN, ASCII board,
 * recent moves, and the verbatim legal-move list to copy from.
 * @param {Array} legal - legal moves for the side to move
 * @returns {string} prompt text
 */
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

/**
 * Extract {move, thought} from a model reply: strips markdown fences, tries a
 * balanced-brace JSON scan, then falls back to a regex over coordinate notation.
 * @param {string} raw - raw model response text
 * @returns {{move:string, thought:string}} thought capped at 180 chars
 */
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

/**
 * Match a coordinate-notation string ('e2e4', 'e7e8q') against the legal move
 * list. When several promotions share the reply, defaults to queen.
 * @param {string} str - model-provided move text
 * @param {Array} legal - legal moves
 * @returns {object|null} the matching move or null
 */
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

/**
 * Ask the model for a move, retrying up to 3 times: each illegal reply is
 * appended to the message list with a correction prompt before re-asking.
 * @param {Array} legal - legal moves the reply must match
 * @returns {Promise<{mv:object,thought:string}|null>} validated move + note, or null
 * @throws {Error} propagates chat() failures to the caller (aiMove falls back)
 */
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
/**
 * Remove all piece elements and clear the pieceEls map.
 * Side effect: mutates DOM and pieceEls.
 */
function clearPieces(){
  pieceEls.forEach(function(el){ if(el.parentNode) el.parentNode.removeChild(el); });
  pieceEls.clear();
}

/**
 * Reset all G fields to a fresh not-started game; hides dialogs and cancels pending AI.
 * Side effect: mutates G; hides #endDialog/#promoSheet.
 */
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

/**
 * Full reset to the pre-game start screen (player = White).
 */
function resetToStart(){
  resetBoardState();
  G.started=false;
  G.player='white';
  clearPieces();
  drawSquares();
  $('#startOverlay').hidden=false;
  renderAll();
}

/**
 * Begin a game as the chosen side; kicks off the AI immediately if it moves first.
 * @param {string} playerSide - 'white' | 'black'
 */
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

/**
 * Take back the last move. With cfg.undoAi only the player's own ply is undone;
 * otherwise plies are popped until it is the player's turn again.
 * Side effect: mutates G.moves/G.st via stored undo closures; may re-trigger the AI.
 */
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
/**
 * Show a transient toast message; newer calls replace the pending hide timer.
 * @param {string} msg - message text
 * @param {number} [ms=2800] - visible duration
 */
function toast(msg,ms){
  const el=$('#toast');
  el.textContent=msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer=setTimeout(function(){ el.classList.remove('show'); },ms||2800);
}

/**
 * Refresh the header/status UI to reflect whether an AI endpoint is configured:
 * status pill, connect/settings buttons, badge and description line.
 * Side effect: writes text/hidden/class on several DOM nodes.
 */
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

/**
 * Populate and show the settings sheet from S.cfg; resets transient UI state.
 * Side effect: writes input values; unhides #settingsSheet.
 */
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
/**
 * Hide the settings sheet.
 */
function closeSettings(){ $('#settingsSheet').hidden=true; }

/**
 * Read the settings form into S.cfg, persist it, refresh labels, and close.
 * Side effect: writes localStorage; toasts the result.
 */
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

/**
 * Probe the endpoint with a trivial chat request using the form's (unsaved) values;
 * restores S.cfg afterwards. Reports success/failure in #testResult.
 * Side effect: temporarily swaps S.cfg; toggles button disabled state.
 */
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

/**
 * Fetch the model list from the configured endpoint and render clickable chips
 * that fill #cfgModel. Side effect: unhides #modelChips; toggles button state.
 */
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
/**
 * Bind every DOM event listener (settings, board pointer input, dialogs,
 * promotion, language menu is wired separately below). Call once at boot.
 */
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
    /**
     * Sync aria-selected and the button label with the current page's file.
     * @returns {void}
     */
    const markLang = () => {
      langItems.forEach(li => {
        const on = li.dataset.value === curFile;
        li.setAttribute('aria-selected', on ? 'true' : 'false');
        if (on) { langFull.textContent = li.dataset.full; langCode.textContent = li.dataset.code; }
      });
    };
    /**
     * Collapse the language dropdown and reset its aria-expanded state.
     * @returns {void}
     */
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
  /**
   * Share the page via the Web Share API, falling back to copying the URL
   * to the clipboard with a toast confirmation. Silently ignores user cancels.
   * @returns {Promise<void>}
   */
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
  /**
   * Hide the contact dialog.
   * @returns {void}
   */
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
  /**
   * Validate the contact form, POST it to the alwaysdata endpoint (with a
   * hidden honeypot field), and show a localized status. Re-enables the
   * send button and restores its label in `finally`.
   * Side effect: network POST; mutates form/status DOM.
   */
  if (contactForm) contactForm.addEventListener('submit', async function(ev){
    ev.preventDefault();
    if (cfSend.disabled) return;
    /**
     * Show a localized status line in the dialog.
     * @param {string} msg - message text
     * @param {boolean} ok - success styling vs error styling
     * @returns {void}
     */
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
