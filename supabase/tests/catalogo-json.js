// Imprime el catálogo de productos.js en el formato de la base (para las pruebas SQL).
const fs = require('fs'), path = require('path');
const src = fs.readFileSync(path.resolve(__dirname, '../../productos.js'), 'utf8');
const PRODUCTS = JSON.parse(src.slice(src.indexOf('const PRODUCTS=') + 15).trim().replace(/;\s*$/, ''));
global.window = {}; require('../../sistema/comun.js');
process.stdout.write(JSON.stringify(window.Anamile.filasCatalogo(PRODUCTS)));
