import { defineConfig } from 'vite';
// Target viejo a propósito: algunos Android traen Chrome/WebView sin actualizar y no corren JS moderno (?., ??).
export default defineConfig({ base: './', oxc: { jsx: { runtime: 'automatic' } }, build: { target: ['es2017', 'chrome61', 'safari11'], cssTarget: ['chrome61', 'safari11'] } });
