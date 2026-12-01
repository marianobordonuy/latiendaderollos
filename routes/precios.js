import { Router } from "express"
import { loadPrecios, savePrecios, loadPreciosRollos, savePreciosRollos, PROCESOS_ROLLO, CALIDADES_ROLLO } from "../lib/storage.js"
import { auth } from "../lib/auth.js"

const router = Router()

/* PRECIOS DE REVELADO DE ROLLOS (protegido — solo los usa el dashboard
   para completar el precio al cargar una orden) */
router.get("/rollos", auth, (req, res) => {
    res.json(loadPreciosRollos())
})

router.put("/rollos", auth, (req, res) => {
    const body = req.body
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        return res.status(400).json({ error: "Body inválido" })
    }
    // Se arma un objeto nuevo solo con los procesos/calidades conocidos, en
    // vez de guardar el body tal cual (no se cuela nada extra).
    const precios = {}
    for (const p of PROCESOS_ROLLO) {
        precios[p] = {}
        for (const c of CALIDADES_ROLLO) {
            const v = body[p]?.[c]
            if (typeof v !== "number" || !Number.isFinite(v) || v < 0) {
                return res.status(400).json({ error: `Precio inválido para ${p} ${c}` })
            }
            precios[p][c] = Math.round(v * 100) / 100
        }
    }
    savePreciosRollos(precios)
    res.json(precios)
})

/* GET PRECIOS (público) */
router.get("/", (req, res) => {
    res.json(loadPrecios())
})

/* UPDATE PRECIOS (protegido) */
router.put("/", auth, (req, res) => {
    const precios = req.body
    if (!precios || typeof precios !== "object" || Array.isArray(precios)) {
        return res.status(400).json({ error: "Body inválido" })
    }
    const entries = Object.entries(precios)
    if (entries.length === 0) {
        return res.status(400).json({ error: "No se recibieron precios" })
    }
    const TIERS = ["precio_1_20", "precio_21_50", "precio_51_100", "precio_101_mas"]
    for (const [size, info] of entries) {
        if (!info || typeof info !== "object") {
            return res.status(400).json({ error: `Precio inválido para ${size}` })
        }
        for (const tier of TIERS) {
            if (typeof info[tier] !== "number" || info[tier] <= 0) {
                return res.status(400).json({ error: `Precio inválido (${tier}) para ${size}` })
            }
        }
        if (typeof info.activo !== "boolean") {
            return res.status(400).json({ error: `Falta el estado 'activo' para ${size}` })
        }
    }
    savePrecios(precios)
    res.json(precios)
})

export default router