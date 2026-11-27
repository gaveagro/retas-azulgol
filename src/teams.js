// Sorteo de equipos balanceados: porteros primero, luego por posición y calificación.
export const POS = ['POR', 'DEF', 'MED', 'DEL'];
export const POS_LABEL = { POR: 'Portero', DEF: 'Defensa', MED: 'Medio', DEL: 'Delantero' };

const sum = (arr) => arr.reduce((s, p) => s + p.s, 0);

export function balanceTeams(players, { noise = 0 } = {}) {
  const pool = players.map((p) => ({
    ...p,
    s: Number(p.score ?? 3),
    k: Number(p.score ?? 3) + (noise ? (Math.random() - 0.5) * noise : 0),
  }));
  const cap = Math.ceil(pool.length / 2);
  const A = [], B = [];

  // 1) Porteros: uno por equipo; los demás juegan en su posición secundaria.
  const gks = pool.filter((p) => p.primary_pos === 'POR').sort((a, b) => b.k - a.k);
  const field = pool.filter((p) => p.primary_pos !== 'POR');
  gks.forEach((g, i) => {
    if (i === 0) A.push({ ...g, role: 'POR' });
    else if (i === 1) B.push({ ...g, role: 'POR' });
    else field.push({ ...g, role: (g.secondary_pos || []).find((x) => x !== 'POR') || 'MED' });
  });
  // Si solo hay un portero, alguien con POR como secundaria cubre el otro equipo.
  if (gks.length === 1) {
    const i = field.findIndex((p) => (p.secondary_pos || []).includes('POR'));
    if (i >= 0) B.push({ ...field.splice(i, 1)[0], role: 'POR' });
  }

  // 2) Resto por posición (DEF, MED, DEL) y de mejor a peor; va al equipo con menos de esa posición / menor suma.
  const order = { DEF: 0, MED: 1, DEL: 2 };
  field
    .map((p) => ({ ...p, role: p.role || p.primary_pos }))
    .sort((a, b) => (order[a.role] ?? 1) - (order[b.role] ?? 1) || b.k - a.k)
    .forEach((p) => {
      const cnt = (t) => t.filter((x) => x.role === p.role).length;
      let target;
      if (A.length >= cap) target = B;
      else if (B.length >= cap) target = A;
      else if (cnt(A) !== cnt(B)) target = cnt(A) < cnt(B) ? A : B;
      else target = sum(A) <= sum(B) ? A : B;
      target.push(p);
    });

  // 3) Ajuste fino: intercambia pares si mejora (diferencia de nivel + reparto de posiciones).
  const roles = ['POR', 'DEF', 'MED', 'DEL'];
  const cost = () =>
    Math.abs(sum(A) - sum(B)) +
    roles.reduce((c, r) => c + 0.8 * Math.abs(A.filter((x) => x.role === r).length - B.filter((x) => x.role === r).length), 0);
  for (let iter = 0; iter < 80; iter++) {
    let best = null, bestCost = cost();
    for (let i = 0; i < A.length; i++)
      for (let j = 0; j < B.length; j++) {
        if ((A[i].role === 'POR') !== (B[j].role === 'POR')) continue; // los porteros se quedan uno por lado
        [A[i], B[j]] = [B[j], A[i]];
        const c = cost();
        [A[i], B[j]] = [B[j], A[i]];
        if (c < bestCost - 0.01) { bestCost = c; best = [i, j]; }
      }
    if (!best) break;
    const [i, j] = best;
    [A[i], B[j]] = [B[j], A[i]];
  }

  const out = {};
  A.forEach((p) => (out[p.id] = 'casaca'));
  B.forEach((p) => (out[p.id] = 'sin'));
  return out;
}

export function teamStrength(players, teams, team) {
  const t = players.filter((p) => teams[p.id] === team);
  return { n: t.length, total: t.reduce((s, p) => s + Number(p.score ?? 3), 0) };
}
