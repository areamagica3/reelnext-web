// Kit ReelNext: venta de un producto descargable con Mercado Pago (pago único), sin cuentas de usuario.
//
// - El precio lo decide el servidor (kit-logica.mjs). El navegador solo pide «quiero pagar».
// - Cada intento tiene su referencia al azar; la compra vale solo si Mercado Pago confirma esa referencia, la moneda, el monto
//   y el estado. Se vuelve a consultar en cada descarga: un pago devuelto o con contracargo corta el acceso.
// - Los archivos NO están en el repositorio (es público): viven en DATA_DIR/kit/ (kit-reelnext.zip y Kit-ReelNext-Guia.pdf).
// - Sin token de Mercado Pago o sin los archivos, el kit responde «todavía no disponible» y el resto de la web sigue igual.
import fs from "node:fs";
import path from "node:path";
import express from "express";
import { esReferenciaDelKit, evaluarPago, firmaValida, firmar, limitador, nuevaReferencia, precioActual, codigoArrepentimiento, validarArrepentimiento } from "./kit-logica.mjs";

const ARCHIVOS = {
  kit: { nombre: "kit-reelnext.zip", tipo: "application/zip" },
  guia: { nombre: "Kit-ReelNext-Guia.pdf", tipo: "application/pdf" },
};
const MAX_DESCARGAS = 30; // por compra, entre los dos archivos

export function montarKit(app, { db, dataDir, baseUrl, secreto }) {
  const env = (n) => String(process.env[n] || "").trim();
  const token = () => env("MERCADOPAGO_ACCESS_TOKEN");
  const api = () => (env("MERCADOPAGO_API_BASE") || "https://api.mercadopago.com").replace(/\/+$/, "");
  const clave = `kit:${secreto}`;
  const carpeta = path.join(dataDir, "kit");
  const archivo = (f) => path.join(carpeta, ARCHIVOS[f].nombre);
  const disponible = () => Boolean(token()) && fs.existsSync(archivo("kit")) && fs.existsSync(archivo("guia"));

  db.exec(`
    CREATE TABLE IF NOT EXISTS kit_intentos (ref TEXT PRIMARY KEY, monto REAL NOT NULL, creado INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS kit_compras (
      pago TEXT PRIMARY KEY, ref TEXT NOT NULL, monto REAL NOT NULL, email TEXT NOT NULL DEFAULT '', estado TEXT NOT NULL,
      descargas INTEGER NOT NULL DEFAULT 0, primera_descarga INTEGER, creado INTEGER NOT NULL, actualizado INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS kit_arrepentimientos (
      codigo TEXT PRIMARY KEY, nombre TEXT NOT NULL, email TEXT NOT NULL, operacion TEXT NOT NULL, motivo TEXT NOT NULL DEFAULT '',
      descargo INTEGER NOT NULL DEFAULT 0, creado INTEGER NOT NULL
    );
  `);

  async function mp(method, ruta, body) {
    const r = await fetch(api() + ruta, {
      method,
      headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json", ...(method === "POST" ? { "X-Idempotency-Key": body?.external_reference || "" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
    return { ok: r.ok, status: r.status, data: await r.json().catch(() => null) };
  }

  /** Consulta el pago en Mercado Pago, lo evalúa contra su intento y deja anotado el resultado. */
  async function revisar(pagoId, ref) {
    if (!/^\d{5,20}$/.test(String(pagoId)) || !esReferenciaDelKit(ref)) return { estado: "no" };
    const intento = db.prepare("SELECT * FROM kit_intentos WHERE ref = ?").get(ref);
    if (!intento) return { estado: "no" };
    const r = await mp("GET", `/v1/payments/${encodeURIComponent(pagoId)}`);
    if (!r.ok) return { estado: r.status === 404 ? "no" : "error" };
    const estado = evaluarPago(r.data, { ref, monto: intento.monto });
    if (estado !== "no") {
      const ahora = Date.now();
      const email = String(r.data?.payer?.email || "").toLowerCase();
      db.prepare(
        "INSERT INTO kit_compras (pago, ref, monto, email, estado, creado, actualizado) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(pago) DO UPDATE SET estado = excluded.estado, email = CASE WHEN excluded.email != '' THEN excluded.email ELSE kit_compras.email END, actualizado = excluded.actualizado"
      ).run(String(pagoId), ref, Number(r.data.transaction_amount), email, estado, ahora, ahora);
    }
    return { estado, ticket: r.data?.transaction_details?.external_resource_url || "" };
  }

  const links = (pago, ref) =>
    Object.fromEntries(Object.keys(ARCHIVOS).map((f) => [f, `/kit/bajar?pago=${encodeURIComponent(pago)}&ref=${encodeURIComponent(ref)}&f=${f}&firma=${firmar(clave, pago, ref, f)}`]));

  const json = express.json({ limit: "8kb" });
  const soloFetch = (req, res, next) => (req.get("X-Requested-With") === "fetch" ? next() : res.status(400).json({ error: "Pedido no válido." }));
  const ip = (req) => req.ip || "?";
  const topePagar = limitador(10, 10 * 60_000);
  const topeEstado = limitador(120, 10 * 60_000);
  const topeRecuperar = limitador(8, 60 * 60_000);
  const topeArrep = limitador(5, 60 * 60_000);
  const topeBajar = limitador(40, 60 * 60_000);

  // Páginas (antes que los archivos públicos)
  const pagina = (nombre) => (_req, res) => res.sendFile(path.join(import.meta.dirname, "public", nombre));
  app.get("/kit/gracias", pagina("kit-gracias.html"));
  app.get("/kit/arrepentimiento", pagina("kit-arrepentimiento.html"));
  app.get("/kit/terminos", pagina("kit-terminos.html"));

  app.get("/api/kit/precio", (_req, res) => res.json({ ...precioActual(), disponible: disponible() }));

  app.post("/api/kit/pagar", soloFetch, async (req, res) => {
    if (!topePagar(ip(req))) return res.status(429).json({ error: "Demasiados intentos. Probá de nuevo en unos minutos." });
    if (!disponible()) return res.status(503).json({ error: "El kit todavía no está a la venta. Volvé en un rato." });
    try {
      const { precio } = precioActual();
      const ref = nuevaReferencia();
      db.prepare("INSERT INTO kit_intentos (ref, monto, creado) VALUES (?, ?, ?)").run(ref, precio, Date.now());
      const vuelta = `${baseUrl}/kit/gracias`;
      const r = await mp("POST", "/checkout/preferences", {
        items: [{ id: "kit-reelnext", title: "Kit ReelNext · videos animados con Claude", description: "Producto digital descargable", quantity: 1, unit_price: precio, currency_id: "ARS", category_id: "learnings" }],
        external_reference: ref,
        back_urls: { success: vuelta, pending: vuelta, failure: `${baseUrl}/kit?pago=fallo` },
        auto_return: "approved",
        notification_url: `${baseUrl}/api/kit/aviso`,
        statement_descriptor: "REELNEXT KIT",
      });
      const url = r.data?.init_point;
      if (!r.ok || !url) {
        console.warn("🧰 Mercado Pago no creó la preferencia del kit:", r.status, JSON.stringify(r.data).slice(0, 300));
        return res.status(502).json({ error: "Mercado Pago no respondió. Probá de nuevo en un momento." });
      }
      res.json({ url });
    } catch (e) {
      console.warn("🧰 Error al iniciar el pago del kit:", e.message);
      res.status(502).json({ error: "No se pudo iniciar el pago. Probá de nuevo en un momento." });
    }
  });

  // La página de gracias pregunta por su pago (llega con payment_id y external_reference desde Mercado Pago).
  app.get("/api/kit/estado", async (req, res) => {
    if (!topeEstado(ip(req))) return res.status(429).json({ estado: "error" });
    if (!token()) return res.json({ estado: "error" });
    try {
      const pago = String(req.query.pago || "");
      const ref = String(req.query.ref || "");
      const { estado, ticket } = await revisar(pago, ref);
      const fuera = { estado };
      if (estado === "aprobado") Object.assign(fuera, { links: links(pago, ref), monto: db.prepare("SELECT monto FROM kit_compras WHERE pago = ?").get(pago)?.monto });
      if (estado === "pendiente" && /^https:\/\/([a-z0-9-]+\.)*mercadopago\.com(\.ar)?\//.test(ticket)) fuera.ticket = ticket;
      res.json(fuera);
    } catch {
      res.json({ estado: "error" });
    }
  });

  app.get("/kit/bajar", async (req, res) => {
    const pago = String(req.query.pago || "");
    const ref = String(req.query.ref || "");
    const f = String(req.query.f || "");
    const volver = `/kit/gracias?payment_id=${encodeURIComponent(pago)}&external_reference=${encodeURIComponent(ref)}`;
    if (!ARCHIVOS[f] || !firmaValida(clave, String(req.query.firma || ""), pago, ref, f)) return res.status(404).send("Link no válido.");
    if (!topeBajar(ip(req))) return res.status(429).send("Demasiadas descargas seguidas. Probá en un rato.");
    if (!fs.existsSync(archivo(f))) return res.status(503).send("El archivo no está disponible en este momento. Escribinos a soporte@reelnext.io.");
    let compra = db.prepare("SELECT * FROM kit_compras WHERE pago = ?").get(pago);
    // Se revalida contra Mercado Pago si pasaron más de 10 minutos: así un pago devuelto deja de descargar.
    if (!compra || Date.now() - compra.actualizado > 10 * 60_000) {
      const { estado } = await revisar(pago, ref).catch(() => ({ estado: "error" }));
      if (estado === "error" && compra?.estado === "aprobado") {
        /* Mercado Pago no respondió: se usa lo último que confirmó */
      } else if (estado !== "aprobado") return res.redirect(302, volver);
      compra = db.prepare("SELECT * FROM kit_compras WHERE pago = ?").get(pago);
    }
    if (!compra || compra.estado !== "aprobado" || compra.ref !== ref) return res.redirect(302, volver);
    if (compra.descargas >= MAX_DESCARGAS) return res.status(429).send("Esta compra ya llegó al tope de descargas. Escribinos a soporte@reelnext.io y te ayudamos.");
    db.prepare("UPDATE kit_compras SET descargas = descargas + 1, primera_descarga = COALESCE(primera_descarga, ?) WHERE pago = ?").run(Date.now(), pago);
    res.setHeader("Cache-Control", "private, no-store");
    res.download(archivo(f), ARCHIVOS[f].nombre, { headers: { "Content-Type": ARCHIVOS[f].tipo } });
  });

  // Aviso de Mercado Pago: se anota la compra (si es del kit) consultando a Mercado Pago; nunca se confía en lo que llega.
  app.post("/api/kit/aviso", json, (req, res) => {
    res.sendStatus(200);
    const id = String(req.body?.data?.id || req.query?.["data.id"] || req.query?.id || "");
    const tipo = String(req.body?.type || req.query?.type || req.query?.topic || "");
    if (!token() || !/^\d{5,20}$/.test(id) || (tipo && !tipo.includes("payment"))) return;
    (async () => {
      const r = await mp("GET", `/v1/payments/${id}`);
      const ref = String(r.data?.external_reference || "");
      if (r.ok && esReferenciaDelKit(ref)) await revisar(id, ref);
    })().catch(() => {});
  });

  // ¿Perdiste el link? Con el correo de Mercado Pago y el número de operación se vuelve a la página de descarga.
  app.post("/api/kit/recuperar", soloFetch, json, async (req, res) => {
    if (!topeRecuperar(ip(req))) return res.status(429).json({ error: "Demasiados intentos. Probá en una hora o escribinos." });
    const operacion = String(req.body?.operacion || "").replace(/\D/g, "");
    const email = String(req.body?.email || "").trim().toLowerCase();
    const no = () => res.status(404).json({ error: "No encontramos una compra aprobada con esos datos. Revisá el número de operación del comprobante y el correo de tu cuenta de Mercado Pago." });
    if (!token() || !/^\d{5,20}$/.test(operacion) || !email.includes("@")) return no();
    const r = await mp("GET", `/v1/payments/${operacion}`).catch(() => ({ ok: false }));
    const ref = String(r.data?.external_reference || "");
    if (!r.ok || !esReferenciaDelKit(ref) || String(r.data?.payer?.email || "").toLowerCase() !== email) return no();
    const { estado } = await revisar(operacion, ref);
    if (estado !== "aprobado") return no();
    res.json({ url: `/kit/gracias?payment_id=${operacion}&external_reference=${ref}` });
  });

  // Botón de arrepentimiento: queda registrado y se entrega el código de trámite en el momento.
  app.post("/api/kit/arrepentimiento", soloFetch, json, (req, res) => {
    if (!topeArrep(ip(req))) return res.status(429).json({ error: "Ya recibimos varios pedidos desde esta conexión. Escribinos a soporte@reelnext.io." });
    const v = validarArrepentimiento(req.body || {});
    if (!v.ok) return res.status(400).json({ error: v.error });
    const codigo = codigoArrepentimiento();
    const compra = db.prepare("SELECT descargas FROM kit_compras WHERE pago = ?").get(v.datos.operacion);
    db.prepare("INSERT INTO kit_arrepentimientos (codigo, nombre, email, operacion, motivo, descargo, creado) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      codigo,
      v.datos.nombre,
      v.datos.email,
      v.datos.operacion,
      v.datos.motivo,
      compra?.descargas ? 1 : 0,
      Date.now()
    );
    console.log(`🧰 Pedido de arrepentimiento ${codigo} (operación ${v.datos.operacion})`);
    res.json({ codigo });
  });
}
