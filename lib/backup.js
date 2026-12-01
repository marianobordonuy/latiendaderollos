import fs from "fs"
import os from "os"
import path from "path"
import { s3, BUCKETS } from "./s3.js"
import { Upload } from "@aws-sdk/lib-storage"
import { db, DATA_DIR, listOrders, listMovimientos, loadPrecios, loadPreciosRollos, loadTalleres } from "./storage.js"
import { fechaUY } from "./fechas.js"

// Cada arranque del server (deploy, reinicio) llama a runBackup() de
// nuevo. Este marcador persiste en el volumen /data entre reinicios y guarda
// la fecha (no una ventana de horas) del último backup: como mucho uno por
// día calendario, sin aritmética de reloj que se pueda desalinear.
const LAST_BACKUP_FILE = path.join(DATA_DIR, ".last_backup")

// La fecha se toma en hora de Uruguay (ver lib/fechas.js): en UTC puro, dos
// backups disparados cerca de las 21:00 (ej. un reinicio del server) podrían
// caer en fechas distintas y correr los dos.
const hoy = () => fechaUY()

function backupHoy() {
    if (!fs.existsSync(LAST_BACKUP_FILE)) return false
    return fs.readFileSync(LAST_BACKUP_FILE, "utf8").trim() === hoy()
}

async function uploadBackup(bucket, key, data, contentType = "application/json") {
    const task = new Upload({
        client: s3,
        params: {
            Bucket:      bucket,
            Key:         key,
            Body:        typeof data === "string" ? Buffer.from(data) : data,
            ContentType: contentType
        }
    })
    await task.done()
}

export async function runBackup() {

    const now       = new Date()
    const timestamp = now.toISOString().replace(/[:.]/g, "-").slice(0, 19)
    const bucket    = BUCKETS.backups

    if (!bucket) {
        console.log("[backup] R2_BUCKET_BACKUPS no configurado, salteando")
        return
    }

    if (backupHoy()) {
        console.log("[backup] ya se corrió hoy, salteando")
        return
    }

    try {
        const orders = listOrders()

        const filmOrders  = orders.filter(o => !o.tipo)
        const printOrders = orders.filter(o => o.tipo === "impresion")
        const tallerOrders = orders.filter(o => o.tipo === "taller" || o.tipo === "taller_espera")
        const servicioOrders = orders.filter(o => o.tipo === "servicio")

        // Red de contención: si algún día se agrega un tipo nuevo y nadie
        // actualiza los filtros de arriba, esas órdenes no deben quedar
        // fuera del backup en silencio.
        const tiposConocidos = new Set([undefined, "impresion", "taller", "taller_espera", "servicio"])
        const otrasOrders = orders.filter(o => !tiposConocidos.has(o.tipo))

        // /film-orders/
        await uploadBackup(
            bucket,
            `film-orders/${timestamp}.json`,
            JSON.stringify(filmOrders, null, 2)
        )
        console.log(`[backup] film-orders OK — ${filmOrders.length} órdenes`)

        // /print-orders/
        await uploadBackup(
            bucket,
            `print-orders/${timestamp}.json`,
            JSON.stringify(printOrders, null, 2)
        )
        console.log(`[backup] print-orders OK — ${printOrders.length} pedidos`)

        // /taller-orders/
        await uploadBackup(
            bucket,
            `taller-orders/${timestamp}.json`,
            JSON.stringify(tallerOrders, null, 2)
        )
        console.log(`[backup] taller-orders OK — ${tallerOrders.length} inscripciones`)

        // /servicio-orders/
        await uploadBackup(
            bucket,
            `servicio-orders/${timestamp}.json`,
            JSON.stringify(servicioOrders, null, 2)
        )
        console.log(`[backup] servicio-orders OK — ${servicioOrders.length} servicios`)

        if (otrasOrders.length > 0) {
            await uploadBackup(
                bucket,
                `other-orders/${timestamp}.json`,
                JSON.stringify(otrasOrders, null, 2)
            )
            console.error(`[backup] ${otrasOrders.length} órdenes con tipo desconocido — guardadas en other-orders/, revisar filtros de backup.js`)
        }

        // /other/ — precios, configuración de talleres y movimientos de caja
        const otros = [
            ["precios",        loadPrecios()],
            ["precios-rollos", loadPreciosRollos()],
            ["talleres",       loadTalleres()],
            ["movimientos",    listMovimientos()]
        ]
        for (const [nombre, datos] of otros) {
            await uploadBackup(bucket, `other/${nombre}-${timestamp}.json`, JSON.stringify(datos, null, 2))
            console.log(`[backup] ${nombre} OK`)
        }

        // /db/ — copia completa de la base. Los JSON de arriba sirven para
        // mirar los datos a ojo; este archivo es el que se usa para restaurar
        // todo tal cual (se reemplaza /data/latienda.db por él).
        // db.backup() saca una copia consistente aunque el server esté
        // escribiendo en ese momento (copiar el archivo a mano no lo es).
        const tmp = path.join(os.tmpdir(), `latienda-${timestamp}.db`)
        try {
            await db.backup(tmp)
            await uploadBackup(bucket, `db/latienda-${timestamp}.db`, fs.createReadStream(tmp), "application/vnd.sqlite3")
            console.log("[backup] base de datos OK")
        } finally {
            fs.rmSync(tmp, { force: true })
        }

        fs.writeFileSync(LAST_BACKUP_FILE, hoy())
        console.log(`[backup] completado — ${timestamp}`)

    } catch (err) {
        console.error("[backup] ERROR:", err.message)
    }
}

export function startBackupScheduler() {

    // Correr una vez al arrancar
    runBackup()

    // Después cada 24 horas
    const INTERVAL = 24 * 60 * 60 * 1000

    setInterval(runBackup, INTERVAL)

    console.log("[backup] scheduler iniciado — cada 24hs")
}