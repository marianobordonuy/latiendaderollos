import { Router } from "express"
import { getOrderByCode, listOrders, insertOrder, saveOrder, deleteOrder, generateHexCode, transaction } from "../lib/storage.js"
import { sendOrdenRecibida } from "../lib/email.js"
import { auth } from "../lib/auth.js"
import { ORDER_STATUSES } from "../lib/orderStatuses.js"
import { MEDIOS_PAGO } from "../lib/caja.js"

const router = Router()

/* Todas las rutas de este router son de administración */
router.use(auth)

const DIAS_ENTREGA_DEFAULT = 7

function fechaEntregaDefault() {
    const d = new Date()
    d.setDate(d.getDate() + DIAS_ENTREGA_DEFAULT)
    return d.toISOString().slice(0, 10)
}

// Precio de una orden de rollo: vacío = sin precio todavía (se completa
// después desde la tarjeta de la orden). Devuelve undefined si es inválido.
function parsearPrecio(v) {
    if (v === undefined || v === null || v === "") return null
    const n = Number(v)
    if (!Number.isFinite(n) || n < 0) return undefined
    return Math.round(n * 100) / 100
}

/* CREATE ORDER */
router.post("/", (req, res) => {
    const total = parsearPrecio(req.body.total)
    if (total === undefined) return res.status(400).json({ error: "Precio inválido" })

    const order  = {
        id:           `LAB-${Date.now()}`,
        twin_check:   req.body.twin_check,
        public_code:  generateHexCode(),
        client: {
            name:  req.body.name,
            email: req.body.email,
            phone: req.body.phone
        },
        film: {
            roll:    req.body.roll,
            process: req.body.process,
            quality: req.body.quality
        },
        total,
        status:         "RECEIVED",
        payment_status: "UNPAID",
        delivery_date:  req.body.delivery_date || fechaEntregaDefault(),
        timeline:       [{ status: "RECEIVED", date: new Date() }],
        created_at:     new Date(),
        updated_at:     new Date()
    }
    insertOrder(order)

    // Email automático al cliente
    if (order.client.email) {
        sendOrdenRecibida(order).catch(err =>
            console.error("Error enviando email de orden:", err.message)
        )
    }

    res.json(order)
})

/* GET ALL ORDERS */
/* GET ALL ORDERS — ?tipo= filtra en el server en vez de traer toda la
   colección y filtrar en el navegador (impresion/taller/taller_espera/
   servicio filtran por el campo tipo; "rollo" son las órdenes de rollo,
   que no tienen tipo). Sin el parámetro, se comporta como antes: todo. */
router.get("/", (req, res) => {
    res.json(listOrders({ tipo: req.query.tipo || undefined }))
})

/* ACTUALIZACIÓN EN LOTE (debe ir antes de /:code/status para no colisionar con esa ruta) */
router.put("/bulk/status", (req, res) => {
    const { codes, status } = req.body

    if (!Array.isArray(codes) || codes.length === 0) {
        return res.status(400).json({ error: "Se espera un array de códigos" })
    }
    if (!ORDER_STATUSES.includes(status)) {
        return res.status(400).json({ error: "status inválido" })
    }

    // En una transacción: o se actualizan todas, o ninguna.
    const updated = transaction(() => {
        let n = 0
        for (const code of codes) {
            const order = getOrderByCode(code)
            if (!order) continue
            order.status     = status
            order.updated_at = new Date()
            order.timeline    = order.timeline || []
            order.timeline.push({ status, date: new Date() })
            saveOrder(order)
            n++
        }
        return n
    })
    res.json({ updated })
})

/* UPDATE STATUS */
router.put("/:code/status", (req, res) => {
    if (!ORDER_STATUSES.includes(req.body.status)) {
        return res.status(400).json({ error: "status inválido" })
    }
    const order = getOrderByCode(req.params.code)
    if (!order) return res.status(404).json({ error: "Order not found" })
    order.status     = req.body.status
    order.updated_at = new Date()
    order.timeline    = order.timeline || []
    order.timeline.push({ status: req.body.status, date: new Date() })
    saveOrder(order)
    res.json(order)
})

const VALID_PAYMENT_STATUSES = ["UNPAID", "PAID"]

/* UPDATE PAYMENT (órdenes de rollo) — además del estado, guarda el precio
   y el medio de pago, y la fecha de cobro (paid_at) que usa la Caja.
   paid_at se fija la primera vez que pasa a PAID: volver a guardar una
   orden ya paga (ej. para corregir el precio) no le cambia el día. */
router.put("/:code/payment", (req, res) => {
    const { payment_status, medio_pago } = req.body
    if (!VALID_PAYMENT_STATUSES.includes(payment_status)) {
        return res.status(400).json({ error: "payment_status inválido" })
    }
    if (payment_status === "PAID" && !MEDIOS_PAGO.includes(medio_pago)) {
        return res.status(400).json({ error: "Medio de pago inválido" })
    }
    const total = parsearPrecio(req.body.total)
    if (total === undefined) return res.status(400).json({ error: "Precio inválido" })

    // Solo órdenes de rollo: impresión/talleres/servicios tienen su propio
    // flujo de pago (MP / efectivo) en sus routers.
    const order = getOrderByCode(req.params.code)
    if (!order || order.tipo) return res.status(404).json({ error: "Order not found" })

    if (payment_status === "PAID") {
        if (order.payment_status !== "PAID") order.paid_at = new Date()
        order.medio_pago = medio_pago
    } else {
        delete order.paid_at
        delete order.medio_pago
    }
    if ("total" in req.body) order.total = total
    order.payment_status = payment_status
    order.updated_at     = new Date()
    saveOrder(order)
    res.json(order)
})

/* DELETE ORDER */
router.delete("/:code", (req, res) => {
    const order = getOrderByCode(req.params.code)
    if (!order) return res.status(404).json({ error: "Order not found" })
    deleteOrder(order.id)
    res.json({ deleted: true })
})

export default router