// Uruguay es UTC-3 todo el año (sin horario de verano). Las fechas
// calendario (el "día" de un backup, de un cobro en la caja) se calculan en
// hora local: en UTC puro, el día cambiaría a las 21:00 en vez de a
// medianoche, y una venta de las 22:00 caería en el día siguiente.
const UY_OFFSET_MS = 3 * 60 * 60 * 1000

// YYYY-MM-DD en hora de Uruguay
export function fechaUY(date = new Date()) {
    return new Date(new Date(date).getTime() - UY_OFFSET_MS).toISOString().slice(0, 10)
}

export function esFechaValida(s) {
    return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s))
}
