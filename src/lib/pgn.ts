/**
 * Minimal PGN parser that keeps variations and comments.
 * Produces a tree of SAN moves per game; legality is checked later on import.
 */

export interface PgnNode {
  san: string;
  comment?: string;
  children: PgnNode[]; // children[0] is the main continuation, the rest are variations
}

export interface PgnGame {
  headers: Record<string, string>;
  /** Comment before the first move. */
  comment?: string;
  /** Moves from the starting position; [0] is the main line. */
  children: PgnNode[];
}

type Token =
  | { t: 'header'; key: string; value: string }
  | { t: 'comment'; text: string }
  | { t: 'open' }
  | { t: 'close' }
  | { t: 'move'; san: string }
  | { t: 'result' };

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (/\s/.test(c)) {
      i++;
    } else if (c === '[') {
      const end = text.indexOf(']', i);
      const body = text.slice(i + 1, end === -1 ? n : end);
      const m = body.match(/^\s*(\w+)\s+"((?:[^"\\]|\\.)*)"\s*$/);
      if (m) tokens.push({ t: 'header', key: m[1], value: m[2].replace(/\\(.)/g, '$1') });
      i = end === -1 ? n : end + 1;
    } else if (c === '{') {
      const end = text.indexOf('}', i);
      const body = text.slice(i + 1, end === -1 ? n : end);
      tokens.push({ t: 'comment', text: body.replace(/\s+/g, ' ').trim() });
      i = end === -1 ? n : end + 1;
    } else if (c === ';') {
      const end = text.indexOf('\n', i);
      tokens.push({ t: 'comment', text: text.slice(i + 1, end === -1 ? n : end).trim() });
      i = end === -1 ? n : end + 1;
    } else if (c === '%' && (i === 0 || text[i - 1] === '\n')) {
      const end = text.indexOf('\n', i);
      i = end === -1 ? n : end + 1; // escape line
    } else if (c === '(') {
      tokens.push({ t: 'open' });
      i++;
    } else if (c === ')') {
      tokens.push({ t: 'close' });
      i++;
    } else {
      let j = i;
      while (j < n && !/[\s{}()[\];]/.test(text[j])) j++;
      const word = text.slice(i, j);
      i = j;
      if (/^(1-0|0-1|1\/2-1\/2|\*)$/.test(word)) {
        tokens.push({ t: 'result' });
        continue;
      }
      if (/^\$\d+$/.test(word)) continue; // NAG
      // Strip move numbers like "12." or "12..." possibly glued to the move ("12.e4").
      const stripped = word.replace(/^\d+\.+/, '').replace(/[!?]+$/, '');
      if (stripped === '' || /^\d+$/.test(stripped)) continue;
      tokens.push({ t: 'move', san: stripped.replace(/^0-0-0/, 'O-O-O').replace(/^0-0/, 'O-O') });
    }
  }
  return tokens;
}

export function parsePgn(text: string): PgnGame[] {
  const tokens = tokenize(text);
  const games: PgnGame[] = [];
  let k = 0;

  while (k < tokens.length) {
    const game: PgnGame = { headers: {}, children: [] };
    while (k < tokens.length && tokens[k].t === 'header') {
      const h = tokens[k] as { key: string; value: string };
      game.headers[h.key] = h.value;
      k++;
    }

    // Parse a sequence of moves into `siblings` (the list the first move goes into).
    const parseLine = (siblings: PgnNode[], setPreComment: (c: string) => void): void => {
      let list = siblings; // where the next move is appended
      let last: PgnNode | null = null;
      let lastParentList: PgnNode[] | null = null;
      while (k < tokens.length) {
        const tok = tokens[k];
        if (tok.t === 'move') {
          const node: PgnNode = { san: tok.san, children: [] };
          list.push(node);
          lastParentList = list;
          last = node;
          list = node.children;
          k++;
        } else if (tok.t === 'comment') {
          if (last) last.comment = last.comment ? `${last.comment} ${tok.text}` : tok.text;
          else setPreComment(tok.text);
          k++;
        } else if (tok.t === 'open') {
          k++;
          // A variation is an alternative to the last move played.
          const target = lastParentList ?? siblings;
          parseLine(target, () => {});
          if (tokens[k]?.t === 'close') k++;
        } else if (tok.t === 'close') {
          return;
        } else if (tok.t === 'result') {
          k++;
          return;
        } else {
          return; // header: next game
        }
      }
    };

    const before = k;
    parseLine(game.children, (c) => {
      game.comment = game.comment ? `${game.comment} ${c}` : c;
    });
    if (k === before) k++; // safety: never loop forever on stray tokens
    if (game.children.length || Object.keys(game.headers).length) games.push(game);
  }
  return games;
}

/** Serialize a list of lines (each a list of SAN + comment) back to PGN for export. */
export function linesToPgn(
  headers: Record<string, string>,
  root: ExportNode[],
  startWhiteToMove = true,
  startMoveNumber = 1,
): string {
  const head = Object.entries(headers)
    .map(([k, v]) => `[${k} "${v.replace(/"/g, '\\"')}"]`)
    .join('\n');
  const out: string[] = [];
  const emit = (nodes: ExportNode[], ply: number, forceNumber: boolean): void => {
    if (nodes.length === 0) return;
    const [main, ...vars] = nodes;
    const writeMove = (node: ExportNode, force: boolean) => {
      const white = ply % 2 === 0;
      const num = Math.floor(ply / 2) + startMoveNumber;
      if (white) out.push(`${num}.`);
      else if (force) out.push(`${num}...`);
      out.push(node.san);
      if (node.comment) out.push(`{ ${node.comment} }`);
    };
    writeMove(main, forceNumber);
    for (const v of vars) {
      out.push('(');
      writeMove(v, true);
      emit(v.children, ply + 1, !!v.comment);
      out.push(')');
    }
    emit(main.children, ply + 1, vars.length > 0 || !!main.comment);
  };
  emit(root, startWhiteToMove ? 0 : 1, true);
  out.push('*');
  return `${head}\n\n${out.join(' ')}\n`;
}

export interface ExportNode {
  san: string;
  comment?: string;
  children: ExportNode[];
}
