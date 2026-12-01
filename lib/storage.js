import fs from "fs"
import path from "path"
import crypto from "crypto"
import Database from "better-sqlite3"

/* =========================
   BASE DE DATOS (SQLite)

   Un solo archivo en el volumen /data. Antes cada cambio leía y reescribía
   un JSON entero (orders.json): un request que guardaba una copia vieja
   pisaba los cambios de otro, y un corte a mitad de escritura dejaba el
   archivo corrupto. Acá cada escritura toca solo su fila y es atómica.

   Las órdenes se guardan como el mismo objeto de siempre (columna `data`,
   JSON) más algunas columnas sueltas que son copias de campos de ese
   objeto, solo para poder buscar/filtrar por SQL. Así las rutas siguen
   trabajando con objetos y no hubo que rediseñar cada tipo de orden.
========================= */

// DATA_DIR solo se cambia para correr el server en local o en pruebas; en
// Fly es siempre el volumen montado en /data.
export const DATA_DIR = process.env.DATA_DIR || "/data"
export const DB_FILE  = path.join(DATA_DIR, "latienda.db")

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true })

export const db = new Database(DB_FILE)
db.pragma("journal_mode = WAL")   // lecturas no bloquean escrituras, y resiste mejor cortes
db.pragma("synchronous = NORMAL") // con WAL es seguro ante caída del proceso
db.pragma("busy_timeout = 5000")  // por si un script (ej. importar) escribe a la vez

db.exec(`
    CREATE TABLE IF NOT EXISTS orders (
        id             TEXT PRIMARY KEY,
        tipo           TEXT,              -- NULL = orden de rollo
        public_code    TEXT NOT NULL,
        twin_check     TEXT,
        taller_id      TEXT,
        status         TEXT,
        payment_status TEXT,
        created_at     TEXT NOT NULL,
        data           TEXT NOT NULL      -- el objeto completo, en JSON
    );
    CREATE INDEX IF NOT EXISTS orders_public_code    ON orders (public_code);
    CREATE INDEX IF NOT EXISTS orders_twin_check     ON orders (twin_check);
    CREATE INDEX IF NOT EXISTS orders_tipo           ON orders (tipo);
    CREATE INDEX IF NOT EXISTS orders_payment_status ON orders (payment_status);

    CREATE TABLE IF NOT EXISTS movimientos (
        id              TEXT PRIMARY KEY,
        tipo            TEXT NOT NULL,    -- ingreso | gasto
        categoria       TEXT NOT NULL,
        descripcion     TEXT NOT NULL,
        medio_pago      TEXT NOT NULL,
        fecha           TEXT NOT NULL,    -- YYYY-MM-DD (hora UY)
        cantidad        INTEGER NOT NULL,
        precio_unitario REAL NOT NULL,
        total           REAL NOT NULL,
        created_at      TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS movimientos_fecha ON movimientos (fecha);

    -- Configuración editable desde el dashboard (precios, talleres).
    CREATE TABLE IF NOT EXISTS config (
        clave TEXT PRIMARY KEY,
        valor TEXT NOT NULL               -- JSON
    );
`)

// Corre fn dentro de una transacción: o se aplican todos los cambios, o
// ninguno (ej. actualizar varias órdenes en lote).
export const transaction = fn => db.transaction(fn)()

/* =========================
   ÓRDENES
========================= */

const iso = d => (d ? new Date(d).toISOString() : null)

function aFila(o) {
    return {
        id:             o.id,
        tipo:           o.tipo ?? null,
        public_code:    o.public_code,
        twin_check:     o.twin_check || null,
        taller_id:      o.taller_id ?? null,
        status:         o.status ?? null,
        payment_status: o.payment_status ?? null,
        created_at:     iso(o.created_at) || new Date().toISOString(),
        data:           JSON.stringify(o)
    }
}

const deFila = fila => (fila ? JSON.parse(fila.data) : null)

const stmt = {
    insert: db.prepare(`
        INSERT INTO orders (id, tipo, public_code, twin_check, taller_id, status, payment_status, created_at, data)
        VALUES (@id, @tipo, @public_code, @twin_check, @taller_id, @status, @payment_status, @created_at, @data)`),
    update: db.prepare(`
        UPDATE orders SET tipo = @tipo, public_code = @public_code, twin_check = @twin_check,
            taller_id = @taller_id, status = @status, payment_status = @payment_status,
            created_at = @created_at, data = @data
        WHERE id = @id`),
    delete:     db.prepare("DELETE FROM orders WHERE id = ?"),
    byId:       db.prepare("SELECT data FROM orders WHERE id = ?"),
    byCode:     db.prepare("SELECT data FROM orders WHERE public_code = ? ORDER BY rowid DESC LIMIT 1"),
    codeExiste: db.prepare("SELECT 1 FROM orders WHERE public_code = ?"),
    // rowid = orden de inserción (el mismo orden que tenía el array del JSON)
    todas:      db.prepare("SELECT data FROM orders ORDER BY rowid"),
    rollos:     db.prepare("SELECT data FROM orders WHERE tipo IS NULL ORDER BY rowid"),
    porTipo:    db.prepare("SELECT data FROM orders WHERE tipo = ? ORDER BY rowid"),
    cobradas:   db.prepare("SELECT data FROM orders WHERE payment_status IN ('PAID', 'PAID_CASH') ORDER BY rowid"),
    porCodigoOTwin: db.prepare(`
        SELECT data FROM orders
        WHERE (public_code = @codigo OR twin_check = @codigo) AND (@soloRollos = 0 OR tipo IS NULL)
        ORDER BY rowid`)
}

export function getOrder(id) {
    return deFila(stmt.byId.get(id))
}

// La orden con ese id, solo si es del tipo indicado ("rollo" = sin tipo).
// Cada router maneja únicamente sus órdenes: así un id de otro tipo da 404.
export function getOrderDeTipo(id, tipo) {
    const o = getOrder(id)
    if (!o) return null
    return (tipo === "rollo" ? !o.tipo : o.tipo === tipo) ? o : null
}

export function getOrderByCode(code) {
    return deFila(stmt.byCode.get(code))
}

// tipo: undefined = todas, "rollo" = las de rollo (sin tipo), o un tipo puntual
export function listOrders({ tipo } = {}) {
    const filas = tipo === undefined ? stmt.todas.all()
        : tipo === "rollo" ? stmt.rollos.all()
        : stmt.porTipo.all(tipo)
    return filas.map(deFila)
}

// Órdenes cobradas (PAID por MP o PAID_CASH a mano), para la Caja.
export function listOrdersCobradas() {
    return stmt.cobradas.all().map(deFila)
}

// Órdenes cuyo código público o twin check coincide (estación, scans).
export function findOrdersByCodigoOTwin(codigo, { soloRollos = false } = {}) {
    return stmt.porCodigoOTwin.all({ codigo, soloRollos: soloRollos ? 1 : 0 }).map(deFila)
}

export function insertOrder(order) {
    stmt.insert.run(aFila(order))
    return order
}

// Guarda el objeto completo de una orden existente (se busca por id).
export function saveOrder(order) {
    const r = stmt.update.run(aFila(order))
    if (r.changes === 0) throw new Error(`saveOrder: no existe la orden ${order.id}`)
    return order
}

export function deleteOrder(id) {
    return stmt.delete.run(id).changes > 0
}

export function generateHexCode() {
    let code
    do {
        code = crypto.randomBytes(3).toString("hex").toUpperCase()
    } while (stmt.codeExiste.get(code))
    return code
}

/* =========================
   MOVIMIENTOS DE CAJA (ventas y gastos cargados a mano)
========================= */

const stmtMov = {
    insert: db.prepare(`
        INSERT INTO movimientos (id, tipo, categoria, descripcion, medio_pago, fecha, cantidad, precio_unitario, total, created_at)
        VALUES (@id, @tipo, @categoria, @descripcion, @medio_pago, @fecha, @cantidad, @precio_unitario, @total, @created_at)`),
    delete: db.prepare("DELETE FROM movimientos WHERE id = ?"),
    rango:  db.prepare(`
        SELECT * FROM movimientos
        WHERE (@desde IS NULL OR fecha >= @desde) AND (@hasta IS NULL OR fecha <= @hasta)
        ORDER BY fecha, created_at`)
}

export function listMovimientos({ desde, hasta } = {}) {
    return stmtMov.rango.all({ desde: desde || null, hasta: hasta || null })
}

export function insertMovimiento(m) {
    stmtMov.insert.run({ ...m, created_at: iso(m.created_at) })
    return m
}

export function deleteMovimiento(id) {
    return stmtMov.delete.run(id).changes > 0
}

/* =========================
   CONFIGURACIÓN (precios, talleres)
========================= */

const stmtConfig = {
    get: db.prepare("SELECT valor FROM config WHERE clave = ?"),
    set: db.prepare("INSERT INTO config (clave, valor) VALUES (?, ?) ON CONFLICT (clave) DO UPDATE SET valor = excluded.valor")
}

export function getConfig(clave, porDefecto) {
    const fila = stmtConfig.get.get(clave)
    return fila ? JSON.parse(fila.valor) : structuredClone(porDefecto)
}

export function setConfig(clave, valor) {
    stmtConfig.set.run(clave, JSON.stringify(valor))
}

/* PRECIOS DE IMPRESIÓN */

export const PRECIOS_DEFAULT = {
    "10x15": { precio_1_20: 60,  precio_21_50: 60,  precio_51_100: 60,  precio_101_mas: 60,  activo: true  },
    "13x18": { precio_1_20: 90,  precio_21_50: 90,  precio_51_100: 90,  precio_101_mas: 90,  activo: true  },
    "15x21": { precio_1_20: 120, precio_21_50: 120, precio_51_100: 120, precio_101_mas: 120, activo: true  },
    "20x30": { precio_1_20: 180, precio_21_50: 180, precio_51_100: 180, precio_101_mas: 180, activo: false }
}

// Precio por unidad según la cantidad total pedida de ese tamaño (todo el
// lote paga el precio del tramo que corresponde a la cantidad, no escalonado).
export function precioUnitario(info, qty) {
    if (qty > 100) return info.precio_101_mas
    if (qty > 50)  return info.precio_51_100
    if (qty > 20)  return info.precio_21_50
    return info.precio_1_20
}

/* Lleva precios guardados en formatos viejos al formato actual (4 tramos
   por tamaño). Solo hace falta al importar un precios.json viejo: lo que se
   guarda desde el dashboard ya está en el formato actual. */
export function normalizarPrecios(data) {
    const out = {}
    for (const [size, val0] of Object.entries(data)) {
        // tamaño -> número
        let val = typeof val0 === "number" ? { precio: val0, activo: true } : val0
        // precio único -> por tramo
        if (typeof val.precio_1_20 !== "number") {
            val = { precio_1_20: val.precio, precio_21_50: val.precio, precio_51_mas: val.precio, activo: val.activo }
        }
        // 3 tramos (1-20/21-50/51+) -> 4 tramos
        if (typeof val.precio_51_100 !== "number") {
            const base = val.precio_51_mas ?? val.precio_1_20
            val = { precio_1_20: val.precio_1_20, precio_21_50: val.precio_21_50, precio_51_100: base, precio_101_mas: base, activo: val.activo }
        }
        out[size] = val
    }
    return out
}

export const loadPrecios = ()     => getConfig("precios", PRECIOS_DEFAULT)
export const savePrecios = data   => setConfig("precios", data)

/* PRECIOS DE REVELADO DE ROLLOS — por proceso y calidad de escaneo.
   0 = sin configurar (la orden se crea sin precio y se completa a mano). */

export const PROCESOS_ROLLO  = ["BW", "C41", "ECN2"]
export const CALIDADES_ROLLO = ["JPG", "TIFF"]
export const PRECIOS_ROLLOS_DEFAULT = Object.fromEntries(
    PROCESOS_ROLLO.map(p => [p, Object.fromEntries(CALIDADES_ROLLO.map(c => [c, 0]))])
)

export function loadPreciosRollos() {
    // Se combina con el default para que un proceso/calidad agregado más
    // adelante aparezca (en 0) aunque lo guardado no lo tenga.
    const data = getConfig("precios_rollos", {})
    const out  = structuredClone(PRECIOS_ROLLOS_DEFAULT)
    for (const p of PROCESOS_ROLLO) Object.assign(out[p], data[p])
    return out
}

export const savePreciosRollos = data => setConfig("precios_rollos", data)

/* TALLERES */

export const TALLERES_DEFAULT = [
    {
        id:           "taller-2026-06-27",
        nombre:       "Curso regular",
        fecha:        "27 de junio + 4, 11, 18 y 25 de julio",
        fecha_inicio: "2026-06-27",
        horario:      "10:00 a 13:00 hs",
        lugar:        "Galería Paseo del Mar, 1er piso, local 114",
        ciudad:       "Punta del Este",
        cupo:         4,
        duracion:     "5 clases",
        incluye:      "2 rollos ByN + 1 rollo Cine/Color + químicos + papel fotográfico",
        precio:       8820,
        activo:       true
    }
]

export const loadTalleres = ()   => getConfig("talleres", TALLERES_DEFAULT)
export const saveTalleres = data => setConfig("talleres", data)
