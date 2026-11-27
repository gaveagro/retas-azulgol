# Retas del sábado ⚽

App web para organizar la reta de los sábados: confirmar asistencia, pagar la cancha, sortear equipos parejos (con casaca / sin casaca) y calificar a los demás al terminar.

- **Frontend:** Vite + React, sitio estático (GitHub Pages o cualquier servidor).
- **Datos:** Supabase. Las tablas `retas_*` no se leen directo; todo pasa por funciones `retas_*` que reciben el token del link personal de cada jugador.
- **Esquema:** `supabase/001_retas.sql`.
- **Variables:** `VITE_SUPABASE_URL` y `VITE_SUPABASE_KEY` (llave pública anon) como variables del repo.
