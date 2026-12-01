/* Importa a la base SQLite los datos de la versión anterior (archivos JSON).

   Uso:  node scripts/importar-json.js [carpeta] [--simular]

   - carpeta: donde están orders.json, precios.json, talleres.json, etc.
     Por defecto, DATA_DIR (/data en el server: los JSON viejos siguen ahí).
   - --simular: muestra qué importaría, sin escribir nada.

   En el server de Fly:
     fly ssh console -C "node /app/scripts/importar-json.js --simular"
     fly ssh console -C "node /app/scripts/importar-json.js"

   Se puede correr más de una vez sin duplicar nada: las órdenes y
   movimientos que ya existen (mismo id) se saltean. La configuración
   (precios, talleres) sí se reemplaza por la de los archivos.
   No borra ni modifica los JSON. */

import fs from "fs"
import path from "path"
import {
    DATA_DIR, transaction, getOrder, insertOrder, insertMovimiento, listMovimientos,
    savePrecios, saveTalleres, savePreciosRollos, normalizarPrecios
} from "../lib/storage.js"

const args     = process.argv.slice(2)
const simular  = args.includes("--simular")
const carpeta  = args.find(a => !a.startsWith("--")) || DATA_DIR

function leer(nombre) {
    const archivo = path.join(carpeta, nombre)
    if (!fs.existsSync(archivo)) return undefined
    return JSON.parse(fs.readFileSync(archivo, "utf8"))
}

const orders         = leer("orders.json") || []
const precios        = leer("precios.json")
const talleres       = leer("talleres.json")
const preciosRollos  = leer("precios_rollos.json")
const movimientos    = leer("movimientos.json") || []

const movimientosExistentes = new Set(listMovimientos().map(m => m.id))
const ordenesNuevas = orders.filter(o => o.id && !getOrder(o.id))
const movsNuevos    = movimientos.filter(m => m.id && !movimientosExistentes.has(m.id))

console.log(`Carpeta: ${carpeta}`)
console.log(`Órdenes:      ${orders.length} en el archivo, ${ordenesNuevas.length} nuevas, ${orders.length - ordenesNuevas.length} ya estaban`)
console.log(`Movimientos:  ${movimientos.length} en el archivo, ${movsNuevos.length} nuevos`)
console.log(`Precios:      ${precios ? "sí" : "no hay archivo"}`)
console.log(`Talleres:     ${talleres ? `${talleres.length} talleres` : "no hay archivo"}`)
console.log(`Precios rollo: ${preciosRollos ? "sí" : "no hay archivo"}`)

const sinId = orders.length - orders.filter(o => o.id).length
if (sinId) console.log(`⚠ ${sinId} órdenes sin id — se saltean`)

if (simular) {
    console.log("\n--simular: no se escribió nada.")
    process.exit(0)
}

transaction(() => {
    for (const o of ordenesNuevas) insertOrder(o)
    for (const m of movsNuevos) insertMovimiento(m)
    if (precios)       savePrecios(normalizarPrecios(precios))
    if (talleres)      saveTalleres(talleres)
    if (preciosRollos) savePreciosRollos(preciosRollos)
})

console.log("\n✓ Importación completa.")
