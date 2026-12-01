import { Router } from "express"
import crypto from "crypto"
import { auth } from "../lib/auth.js"
import { listOrdersCobradas, listMovimientos, insertMovimiento, deleteMovimiento } from "../lib/storage.js"
import { armarCaja, MEDIOS_PAGO, CATEGORIAS_INGRESO, CATEGORIAS_GASTO, redondear } from "../lib/caja.js"
import { fechaUY, esFechaValida } from "../lib/fechas.js"

const router = Router()

/* Todas las rutas de este router son de administración */
router.use(auth)

/* CONFIG — medios de pago y categorías, para armar los selects del
   dashboard sin duplicar las listas en el HTML. */
router.get("/config", (req, res) => {
    res.json({ medios_pago: MEDIOS_PAGO, categorias_ingreso: CATEGORIAS_INGRESO, categorias_gasto: CATEGORIAS_GASTO })
})

/* MOVIMIENTOS + RESUMEN de un rango de fechas (?desde=YYYY-MM-DD&hasta=...) */
router.get("/", (req, res) => {
    const { desde, hasta } = req.query
    if ((desde && !esFechaValida(desde)) || (hasta && !esFechaValida(hasta))) {
        return res.status(400).json({ error: "Fechas inválidas (formato YYYY-MM-DD)" })
    }
    res.json(armarCaja(listOrdersCobradas(), listMovimientos({ desde, hasta }), { desde, hasta }))
})

/* REGISTRAR VENTA O GASTO MANUAL */
router.post("/movimientos", (req, res) => {
    const tipo        = req.body.tipo
    const categoria   = req.body.categoria
    const descripcion = String(req.body.descripcion || "").trim()
    const medio_pago  = req.body.medio_pago
    const fecha       = req.body.fecha || fechaUY()
    const cantidad    = req.body.cantidad === undefined ? 1 : Number(req.body.cantidad)
    const precio      = Number(req.body.precio_unitario)

    if (!["ingreso", "gasto"].includes(tipo)) {
        return res.status(400).json({ error: "tipo inválido" })
    }
    const categorias = tipo === "gasto" ? CATEGORIAS_GASTO : CATEGORIAS_INGRESO
    if (!Object.hasOwn(categorias, categoria)) {
        return res.status(400).json({ error: "Categoría inválida" })
    }
    if (!descripcion) {
        return res.status(400).json({ error: "Falta la descripción" })
    }
    if (!MEDIOS_PAGO.includes(medio_pago)) {
        return res.status(400).json({ error: "Medio de pago inválido" })
    }
    if (!esFechaValida(fecha)) {
        return res.status(400).json({ error: "Fecha inválida" })
    }
    if (!Number.isInteger(cantidad) || cantidad < 1) {
        return res.status(400).json({ error: "La cantidad tiene que ser un número entero mayor a 0" })
    }
    if (!Number.isFinite(precio) || precio <= 0) {
        return res.status(400).json({ error: "El monto tiene que ser mayor a 0" })
    }

    const movimiento = {
        id:              `MOV-${Date.now()}-${crypto.randomBytes(2).toString("hex")}`,
        tipo, categoria, descripcion, medio_pago, fecha, cantidad,
        precio_unitario: redondear(precio),
        total:           redondear(precio * cantidad),
        created_at:      new Date()
    }

    insertMovimiento(movimiento)
    res.json(movimiento)
})

/* ELIMINAR MOVIMIENTO MANUAL (los que salen de órdenes se manejan desde la
   orden: cambiando su pago o borrándola) */
router.delete("/movimientos/:id", (req, res) => {
    if (!deleteMovimiento(req.params.id)) return res.status(404).json({ error: "Movimiento no encontrado" })
    res.json({ deleted: true })
})

export default router
