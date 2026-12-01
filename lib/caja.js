import { fechaUY } from "./fechas.js"

export const MEDIOS_PAGO = ["EFECTIVO", "TRANSFERENCIA", "TARJETA", "MERCADOPAGO"]

export const CATEGORIAS_INGRESO = {
    ARTICULO: "Artículo",
    SERVICIO: "Servicio",
    OTRO:     "Otro ingreso"
}

export const CATEGORIAS_GASTO = {
    QUIMICOS:   "Químicos",
    INSUMOS:    "Insumos (papel, envases)",
    MERCADERIA: "Compra de mercadería",
    ALQUILER:   "Alquiler",
    SERVICIOS:  "Servicios (luz, agua, internet)",
    IMPUESTOS:  "Impuestos y comisiones",
    OTRO:       "Otro gasto"
}

const ORIGEN_ORDEN = {
    rollo:     "Revelado",
    impresion: "Impresión",
    taller:    "Taller",
    servicio:  "Servicio (link MP)"
}

const ESTADOS_COBRADO = ["PAID", "PAID_CASH"]

export const redondear = n => Math.round(n * 100) / 100

// Medio de pago de una orden cobrada. Las órdenes viejas (de antes de que
// existiera la caja) no tienen medio_pago guardado: las de MP se deducen,
// los rollos quedan "sin especificar".
function medioDeOrden(o) {
    if (o.medio_pago) return o.medio_pago
    if (o.payment_status === "PAID_CASH") return "EFECTIVO"
    if (!o.tipo) return "SIN_ESPECIFICAR"
    return "MERCADOPAGO"
}

function descripcionDeOrden(o) {
    const cliente = o.client?.name || o.client?.nombre || ""
    switch (o.tipo) {
        case undefined:   return `${o.film?.roll || "Rollo"} · ${o.film?.process || ""}/${o.film?.quality || ""} — ${cliente}`
        case "impresion": return `Copias ${o.id} — ${cliente}`
        case "taller":    return `${o.taller_snapshot?.nombre || o.taller_id} — ${cliente}`
        case "servicio":  return `${o.concepto} — ${cliente}`
        default:          return `${o.id} — ${cliente}`
    }
}

/* Convierte órdenes cobradas + movimientos manuales en una lista única de
   movimientos de caja, filtrada por rango de fechas (YYYY-MM-DD, inclusive).

   Una orden cuenta como ingreso cuando está cobrada (PAID por MP, o PAID_CASH
   / PAID marcado a mano), en la fecha en que se cobró (paid_at). Las órdenes
   cobradas antes de que existiera paid_at usan la fecha de creación. Una
   orden reembolsada (REFUNDED, etc.) deja de estar cobrada y sale sola.

   Devuelve también cuántos rollos cobrados no tienen precio cargado, para
   avisar en el dashboard (cuentan $0 hasta que se les ponga precio). */
export function armarCaja(orders, manuales, { desde, hasta }) {
    const enRango = f => (!desde || f >= desde) && (!hasta || f <= hasta)

    const movimientos = []
    let rollosSinPrecio = 0

    for (const o of orders) {
        if (!ESTADOS_COBRADO.includes(o.payment_status)) continue
        const tipo = o.tipo || "rollo"
        if (!ORIGEN_ORDEN[tipo]) continue // taller_espera u otros: no cobran

        const fecha = fechaUY(o.paid_at || o.created_at)
        if (!enRango(fecha)) continue

        const sinPrecio = typeof o.total !== "number"
        if (sinPrecio) rollosSinPrecio++

        movimientos.push({
            id:          o.id,
            ref:         o.public_code,
            tipo:        "ingreso",
            origen:      ORIGEN_ORDEN[tipo],
            fecha,
            descripcion: descripcionDeOrden(o),
            medio_pago:  medioDeOrden(o),
            monto:       sinPrecio ? 0 : o.total,
            sin_precio:  sinPrecio,
            manual:      false,
            ts:          new Date(o.paid_at || o.created_at).getTime()
        })
    }

    for (const m of manuales) {
        if (!enRango(m.fecha)) continue
        const cats = m.tipo === "gasto" ? CATEGORIAS_GASTO : CATEGORIAS_INGRESO
        movimientos.push({
            id:          m.id,
            tipo:        m.tipo,
            origen:      cats[m.categoria] || m.categoria,
            categoria:   m.categoria,
            fecha:       m.fecha,
            descripcion: m.cantidad > 1 ? `${m.descripcion} (×${m.cantidad})` : m.descripcion,
            medio_pago:  m.medio_pago,
            monto:       m.total,
            manual:      true,
            ts:          new Date(m.created_at).getTime()
        })
    }

    // Más reciente primero; dentro del mismo día, por hora de carga/cobro.
    movimientos.sort((a, b) => b.fecha.localeCompare(a.fecha) || b.ts - a.ts)

    const resumen = { ingresos: 0, gastos: 0, neto: 0, por_origen: {}, por_medio: {}, gastos_por_categoria: {} }
    for (const m of movimientos) {
        if (m.tipo === "gasto") {
            resumen.gastos += m.monto
            resumen.gastos_por_categoria[m.origen] = (resumen.gastos_por_categoria[m.origen] || 0) + m.monto
        } else {
            resumen.ingresos += m.monto
            resumen.por_origen[m.origen] = (resumen.por_origen[m.origen] || 0) + m.monto
            resumen.por_medio[m.medio_pago] = (resumen.por_medio[m.medio_pago] || 0) + m.monto
        }
    }
    resumen.ingresos = redondear(resumen.ingresos)
    resumen.gastos   = redondear(resumen.gastos)
    resumen.neto     = redondear(resumen.ingresos - resumen.gastos)
    for (const k of ["por_origen", "por_medio", "gastos_por_categoria"]) {
        for (const key of Object.keys(resumen[k])) resumen[k][key] = redondear(resumen[k][key])
    }

    return { movimientos, resumen, rollos_sin_precio: rollosSinPrecio }
}
