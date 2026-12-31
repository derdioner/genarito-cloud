const express = require('express');
const admin = require('firebase-admin');
const path = require('path');
const fs = require('fs');

const app = express();
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true }));

// --- CONFIGURACIÓN DE VARIABLES DE ENTORNO (0 COSTO) ---
const PORT = process.env.PORT || 3000;
const MIGO_INSTANCE = process.env.MIGO_INSTANCE || "eea35323-c978-443c-b00d-6ba5ee3ddc9b"; // Genarito: 947836063
const MIGO_API_KEY = process.env.MIGO_API_KEY || "EB08E3C1-0DF4-48DD-9EB5-19D26053D94A";
const MIGO_DNI_TOKEN = process.env.MIGO_DNI_TOKEN || "CSqZeeppmaJm4sxZUsSIUerIcz61PPFnmuOsWyq6GSybBWf0cN0wW7QKaF1u";
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";

// --- INICIALIZACIÓN DE FIREBASE (PROYECTO: iee-genaro-herrera) ---
try {
    if (!admin.apps.length) {
        let credential;
        if (process.env.FIREBASE_SERVICE_ACCOUNT) {
            let saJson = process.env.FIREBASE_SERVICE_ACCOUNT;
            if (!saJson.trim().startsWith('{')) {
                saJson = Buffer.from(saJson, 'base64').toString('utf-8');
            }
            credential = admin.credential.cert(JSON.parse(saJson));
        } else {
            const localKeyPath = path.join(__dirname, 'serviceAccountKey.json');
            if (fs.existsSync(localKeyPath)) {
                credential = admin.credential.cert(require(localKeyPath));
            } else {
                console.warn("⚠️ No se encontró serviceAccountKey.json ni FIREBASE_SERVICE_ACCOUNT en entorno.");
            }
        }

        if (credential) {
            admin.initializeApp({ credential });
            console.log("🔥 Conectado exitosamente a Firebase Firestore (iee-genaro-herrera).");
        }
    }
} catch (e) {
    console.error("❌ Error inicializando Firebase:", e.message);
}

const db = admin.apps.length ? admin.firestore() : null;

// Caché de contexto para no saturar lecturas en Firestore
let aiMemoryCache = {
    compiledContext: "",
    staffList: [],
    feesList: [],
    schedulesList: [],
    lastFetch: 0
};

// Formato de fecha para Perú (America/Lima)
function getFormattedDate(date = new Date()) {
    try {
        const formatter = new Intl.DateTimeFormat('es-PE', {
            timeZone: 'America/Lima',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        });
        return formatter.format(date);
    } catch (e) {
        const d = date.getDate().toString().padStart(2, '0');
        const m = (date.getMonth() + 1).toString().padStart(2, '0');
        const y = date.getFullYear();
        return `${d}/${m}/${y}`;
    }
}

// Envío de WhatsApp a través de Migo API
async function enviarWhatsAppMigo(phone, message) {
    let cleanPhone = phone ? phone.toString().trim() : '';
    if (!cleanPhone.endsWith('@lid')) {
        cleanPhone = cleanPhone.replace(/\D/g, '');
        if (cleanPhone.length === 9) cleanPhone = '51' + cleanPhone;
    }

    console.log(`📤 Enviando WhatsApp a ${cleanPhone}...`);

    try {
        const response = await fetch(`https://chat.migo.pe/message/sendText/${MIGO_INSTANCE}`, {
            method: 'POST',
            headers: {
                'apikey': MIGO_API_KEY,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                number: cleanPhone,
                text: message
            })
        });

        const data = await response.json();
        console.log(`✅ Respuesta de Migo:`, JSON.stringify(data));
        return { success: true, data };
    } catch (error) {
        console.error('❌ Error en enviarWhatsAppMigo:', error.message);
        return { success: false, error: error.message };
    }
}

// Registro en memoria de últimas peticiones para diagnóstico en tiempo real
const requestLogs = [];

function recordIncoming(req, note = '') {
    const entry = {
        time: new Date().toLocaleTimeString('es-PE', { timeZone: 'America/Lima' }),
        method: req.method,
        url: req.originalUrl || req.url,
        body: req.body,
        note: note
    };
    requestLogs.unshift(entry);
    if (requestLogs.length > 50) requestLogs.pop();
}

// Middleware de diagnóstico: registrar todo tráfico (excepto /health para no saturar)
app.use((req, res, next) => {
    if (req.path !== '/health') {
        recordIncoming(req, `HTTP ${req.method} ${req.originalUrl || req.path}`);
    }
    next();
});

// ==========================================
//   RUTAS DE SALUD Y VERIFICACIÓN
// ==========================================
app.get('/', (req, res) => {
    res.json({
        status: "online",
        name: "Genarito Cloud Assistant - I.E.E. Genaro Herrera",
        platform: "Vercel Serverless (0 Cost)",
        time: new Date().toISOString()
    });
});

app.get('/health', (req, res) => {
    res.send("OK");
});

app.get('/logs', (req, res) => {
    res.json({
        total: requestLogs.length,
        logs: requestLogs
    });
});

// ==========================================
//   PUENTE AUTOMÁTICO YAPE (MATRÍCULA 2027)
// ==========================================
const GH_PROJECT_ID = 'gh20261';
const GH_FS_BASE = `https://firestore.googleapis.com/v1/projects/${GH_PROJECT_ID}/databases/(default)/documents`;
const YAPE_WEBHOOK_SECRET = process.env.YAPE_WEBHOOK_SECRET || 'GH2027_YAPE';

app.use('/api/yape', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-yape-secret');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
});

function fromFsValue(v) {
    if (!v) return null;
    if ('stringValue' in v) return v.stringValue;
    if ('integerValue' in v) return Number(v.integerValue);
    if ('doubleValue' in v) return Number(v.doubleValue);
    if ('booleanValue' in v) return v.booleanValue;
    if ('timestampValue' in v) return v.timestampValue;
    return null;
}

function toFsFields(obj) {
    const fields = {};
    for (const [k, val] of Object.entries(obj)) {
        if (val === undefined || val === null) continue;
        if (typeof val === 'number') fields[k] = Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
        else if (typeof val === 'boolean') fields[k] = { booleanValue: val };
        else fields[k] = { stringValue: String(val) };
    }
    return fields;
}

async function ghRunQuery(collectionId, fieldPath, stringValue) {
    const resp = await fetch(`${GH_FS_BASE}:runQuery`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            structuredQuery: {
                from: [{ collectionId }],
                where: {
                    fieldFilter: {
                        field: { fieldPath },
                        op: 'EQUAL',
                        value: { stringValue }
                    }
                }
            }
        })
    });
    const rows = await resp.json();
    if (!Array.isArray(rows)) return [];
    return rows.filter(r => r.document).map(r => {
        const docId = r.document.name.split('/').pop();
        const data = {};
        for (const [k, v] of Object.entries(r.document.fields || {})) {
            data[k] = fromFsValue(v);
        }
        return { docId, ...data };
    });
}

async function ghAddDoc(collectionId, dataObj) {
    const resp = await fetch(`${GH_FS_BASE}/${collectionId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields: toFsFields(dataObj) })
    });
    const doc = await resp.json();
    return doc?.name ? doc.name.split('/').pop() : null;
}

async function ghPatchDoc(collectionId, docId, dataObj) {
    const keys = Object.keys(dataObj);
    const mask = keys.map(k => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
    await fetch(`${GH_FS_BASE}/${collectionId}/${docId}?${mask}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields: toFsFields(dataObj) })
    });
}

function normalizeWords(str) {
    return String(str || '')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .toUpperCase()
        .replace(/[^A-Z*\s]/g, ' ')
        .split(/\s+/)
        .filter(w => w.replace(/\*/g, '').length >= 3);
}

function namesMatch(parentName, senderName) {
    const wp = normalizeWords(parentName).map(w => w.replace(/\*/g, ''));
    const ws = normalizeWords(senderName);
    if (wp.length === 0 || ws.length === 0) return false;
    let matches = 0;
    for (const rawS of ws) {
        const cleanS = rawS.replace(/\*/g, '');
        const isPrefix = rawS.includes('*');
        const hit = wp.some(p => isPrefix ? p.startsWith(cleanS) : (p === cleanS || p.startsWith(cleanS)));
        if (hit) matches++;
    }
    return matches >= 2 || (ws.length === 1 && matches === 1);
}

function parseYapeNotification(title = '', text = '') {
    const full = `${title} ${text}`.replace(/\s+/g, ' ').trim();
    const lower = full.toLowerCase();

    // Ignorar pagos salientes ("Yapeaste...")
    if (lower.includes('yapeaste') || lower.includes('enviaste')) {
        return { incoming: false };
    }

    const amountMatch = full.match(/S\/\.?\s*(\d+(?:[.,]\d{1,2})?)/i);
    const amount = amountMatch ? parseFloat(amountMatch[1].replace(',', '.')) : null;
    const dniMatch = full.match(/\b(\d{8})\b/);
    const dniInMsg = dniMatch ? dniMatch[1] : '';
    const secMatch = full.match(/seguridad\s*(?:es)?[:\s]+(\d{3,4})/i);
    const securityCode = secMatch ? secMatch[1] : '';

    let senderName = '';
    const m1 = full.match(/te yape[oó]\s+([A-Za-zÁÉÍÓÚÑáéíóúñ*\s]+?)\s+(?:por\s+)?S\//i);
    const m2 = full.match(/([A-Za-zÁÉÍÓÚÑáéíóúñ*\s]+?)\s+te envi[oó]\s+(?:un pago\s+por\s+)?S\//i);
    if (m1) senderName = m1[1].replace(/^Confirmaci[oó]n de Pago\s*/i, '').trim();
    else if (m2) senderName = m2[1].replace(/^Confirmaci[oó]n de Pago\s*/i, '').replace(/^Yape!\s*/i, '').trim();

    return {
        incoming: Boolean(amount && amount > 0),
        amount,
        dniInMsg,
        securityCode,
        senderName,
        rawText: full
    };
}

async function aprobarTicketAutomatico(ticketCode, siblings, yapeNotifDocId) {
    for (const sib of siblings) {
        await ghPatchDoc('enrollments_2027', sib.docId, {
            paymentStatus: 'PAGADO',
            validatedByName: 'YAPE AUTOMÁTICO'
        });
        await ghPatchDoc('students', sib.dni, {
            id: sib.dni,
            n: sib.name,
            level: sib.level || 'SECUNDARIA',
            g: String(sib.grade || '1'),
            s: sib.section || 'A',
            parentDNI: sib.parentDNI || '',
            parentName: sib.parentName || '',
            parentPhone: sib.parentPhone || '',
            enrolledYear: '2027'
        });
    }

    if (yapeNotifDocId) {
        await ghPatchDoc('yape_notifications', yapeNotifDocId, {
            status: 'USADO',
            matchedTicket: ticketCode,
            matchedAt: new Date().toISOString()
        });
    }

    const first = siblings[0];
    if (first && /^9\d{8}$/.test(String(first.parentPhone || ''))) {
        const listStr = siblings.map(s => `${s.name} (${s.level} ${s.grade} "${s.section}")`).join(', ');
        const msg = `*I.E.E. GENARO HERRERA - RATIFICACIÓN APROBADA 2027 ✅*\nTicket: *${ticketCode}*\nApoderado: ${first.parentName}\nEstudiantes: ${listStr}\nPago APAFA: *S/ ${Number(first.familyApafaTotal || 40).toFixed(2)} VALIDADO AUTOMÁTICAMENTE*\n\n¡Gracias! Su ratificación 2027 ha sido confirmada.`;
        await enviarWhatsAppMigo(first.parentPhone, msg).catch(() => {});
    }
}

app.post('/api/yape/webhook', async (req, res) => {
    try {
        const secret = req.headers['x-yape-secret'] || req.body?.secret || '';
        if (secret !== YAPE_WEBHOOK_SECRET) {
            return res.status(401).json({ ok: false, error: 'Secret inválido' });
        }

        const { title = '', text = '' } = req.body || {};
        const parsed = parseYapeNotification(title, text);
        if (!parsed.incoming) {
            return res.json({ ok: true, ignored: true, reason: 'No es abono entrante' });
        }

        const notifId = await ghAddDoc('yape_notifications', {
            amount: parsed.amount,
            dniInMsg: parsed.dniInMsg,
            securityCode: parsed.securityCode || '',
            senderName: parsed.senderName,
            rawText: parsed.rawText,
            status: 'DISPONIBLE',
            createdAt: new Date().toISOString()
        });

        // Buscar solicitudes pendientes en enrollments_2027
        const pendingDocs = await ghRunQuery('enrollments_2027', 'paymentStatus', 'PENDIENTE_VALIDACION');
        const byTicket = new Map();
        for (const d of pendingDocs) {
            const key = d.ticketCode || d.docId;
            if (!byTicket.has(key)) byTicket.set(key, []);
            byTicket.get(key).push(d);
        }

        for (const [ticketCode, siblings] of byTicket.entries()) {
            const first = siblings[0];
            const expectedAmount = Number(first.familyApafaTotal ?? 40);
            if (Math.abs(expectedAmount - parsed.amount) > 0.01) continue;

            const studentDnis = siblings.map(s => String(s.dni));
            const dniMatches = parsed.dniInMsg && (parsed.dniInMsg === String(first.parentDNI) || studentDnis.includes(parsed.dniInMsg));
            const nameMatches = namesMatch(first.parentName, parsed.senderName);

            if (dniMatches || nameMatches) {
                await aprobarTicketAutomatico(ticketCode, siblings, notifId);
                return res.json({ ok: true, approved: true, ticketCode, notifId });
            }
        }

        return res.json({ ok: true, approved: false, storedNotifId: notifId });
    } catch (e) {
        console.error('Error /api/yape/webhook:', e);
        return res.status(500).json({ ok: false, error: e.message });
    }
});

app.post('/api/yape/claim', async (req, res) => {
    try {
        const { ticketCode, parentDNI, parentName, studentDNIs = [], expectedAmount = 40 } = req.body || {};
        if (!ticketCode) return res.status(400).json({ ok: false, error: 'ticketCode requerido' });

        const available = await ghRunQuery('yape_notifications', 'status', 'DISPONIBLE');
        const match = available.find(n => {
            if (Math.abs(Number(n.amount) - Number(expectedAmount)) > 0.01) return false;
            const dniOk = n.dniInMsg && (n.dniInMsg === String(parentDNI) || studentDNIs.includes(n.dniInMsg));
            const nameOk = namesMatch(parentName, n.senderName);
            return dniOk || nameOk;
        });

        if (!match) {
            return res.json({ ok: true, approved: false });
        }

        const siblings = await ghRunQuery('enrollments_2027', 'ticketCode', ticketCode);
        if (siblings.length === 0) {
            return res.json({ ok: true, approved: false });
        }

        await aprobarTicketAutomatico(ticketCode, siblings, match.docId);
        return res.json({ ok: true, approved: true, ticketCode });
    } catch (e) {
        console.error('Error /api/yape/claim:', e);
        return res.status(500).json({ ok: false, approved: false, error: e.message });
    }
});

app.post('/api/yape/analyze-voucher', async (req, res) => {
    try {
        const { imageBase64, mimeType } = req.body || {};
        if (!imageBase64 || !GEMINI_API_KEY) {
            return res.json({ ok: true, aiAvailable: false, parsed: null });
        }

        const prompt = `Analiza esta captura de pago de Perú (Yape, Plin o transferencia). Responde SOLO JSON válido:
{"isPaymentVoucher":true/false,"app":"YAPE"|"PLIN"|"TRANSFERENCIA"|"OTRO","amount":numero o null,"recipientName":string o null,"senderName":string o null,"operationNumber":string o null,"dateTimeText":string o null,"confidence":"ALTA"|"MEDIA"|"BAJA","notes":string}`;

        const resp = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    contents: [{ parts: [{ text: prompt }, { inlineData: { mimeType: mimeType || 'image/jpeg', data: imageBase64 } }] }],
                    generationConfig: { temperature: 0.1, responseMimeType: 'application/json' }
                })
            }
        );

        if (!resp.ok) return res.json({ ok: true, aiAvailable: false, parsed: null });
        const data = await resp.json();
        const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        const parsed = JSON.parse(rawText.replace(/```json\s*|\s*```/g, '').trim());
        return res.json({ ok: true, aiAvailable: true, parsed });
    } catch (e) {
        return res.json({ ok: true, aiAvailable: false, parsed: null });
    }
});

// Función auxiliar para responder 200 OK en entornos Serverless y VPS
function sendOk(res, msg = 'ok') {
    if (!res.headersSent) {
        res.status(200).json({ status: 'ok', msg });
    }
}

// Actualizar caché de Firestore para tutores, tarifario y horarios
async function refreshCacheIfNeeded() {
    if (!db) return;
    if (Date.now() - aiMemoryCache.lastFetch < 3600000 && aiMemoryCache.compiledContext) return;

    try {
        let staffText = "TUTORES 2026:\n";
        const staffList = [];
        const staffSnap = await db.collection('staff_assignments').get();
        staffSnap.forEach(d => {
            const t = d.data();
            staffList.push(t);
            staffText += `${t.grade}${t.section}: ${t.teacherName} (${t.phone || 'Sin número'})\n`;
        });

        let feesText = "\nCOSTOS DE TRÁMITES (TARIFARIO 2026):\n";
        const feesList = [];
        const feesSnap = await db.collection('administrative_fees').get();
        feesSnap.forEach(d => {
            const f = d.data();
            feesList.push(f);
            feesText += `- ${f.name}: S/ ${f.price}. ${f.notes || ''}\n`;
        });

        let schedText = "\nHORARIOS ACADÉMICOS (PROFESORES POR AULA):\n";
        const schedulesList = [];
        const schedSnap = await db.collection('schedules').get();
        schedSnap.forEach(d => {
            const s = d.data();
            schedulesList.push(s);
            schedText += `${s.grade}${s.section} | Curso: ${s.subject} -> Docente: ${s.teacherName}\n`;
        });

        aiMemoryCache = {
            compiledContext: staffText + feesText + schedText,
            staffList,
            feesList,
            schedulesList,
            lastFetch: Date.now()
        };
        console.log("🔄 Caché Global actualizado desde Firestore.");
    } catch (e) {
        console.error("⚠️ Error actualizando caché:", e.message);
    }
}

// Búsqueda inteligente de estudiante en Firestore por DNI o texto que contenga DNI
async function buscarEstudianteEnBD(rawInput) {
    if (!db || !rawInput) return null;

    const dniMatch = String(rawInput).match(/\b\d{8}\b/);
    const candidateDni = dniMatch ? dniMatch[0] : String(rawInput).replace(/\D/g, '');

    if (candidateDni && candidateDni.length === 8) {
        // A. Búsqueda directa por ID de documento (clave primaria)
        try {
            const docRef = await db.collection('students').doc(candidateDni).get();
            if (docRef.exists) {
                const data = docRef.data();
                return {
                    id: docRef.id,
                    dni: candidateDni,
                    studentName: data.studentName || data.name || data.n || "Estudiante",
                    grade: data.grade || data.g || "",
                    section: data.section || data.s || "",
                    raw: data
                };
            }
        } catch (e) {
            console.error("Error en doc lookup:", e.message);
        }

        // B. Búsqueda por campos studentDni, dni, id (string y number)
        const dniNum = parseInt(candidateDni, 10);
        const queries = [
            db.collection('students').where('studentDni', '==', candidateDni).limit(1).get(),
            db.collection('students').where('dni', '==', candidateDni).limit(1).get(),
            db.collection('students').where('id', '==', candidateDni).limit(1).get()
        ];
        if (!isNaN(dniNum)) {
            queries.push(db.collection('students').where('studentDni', '==', dniNum).limit(1).get());
            queries.push(db.collection('students').where('id', '==', dniNum).limit(1).get());
        }

        try {
            const results = await Promise.all(queries);
            for (const snap of results) {
                if (!snap.empty) {
                    const doc = snap.docs[0];
                    const data = doc.data();
                    return {
                        id: doc.id,
                        dni: candidateDni,
                        studentName: data.studentName || data.name || data.n || "Estudiante",
                        grade: data.grade || data.g || "",
                        section: data.section || data.s || "",
                        raw: data
                    };
                }
            }
        } catch (e) {
            console.error("Error en query lookup:", e.message);
        }
    }

    return null;
}

// Búsqueda académica integral (Cierre 2026, Recuperación, Tercio Superior y datos de apoderado)
async function buscarEstudianteAcademico(rawInput) {
    if (!db || !rawInput) return null;
    const text = String(rawInput).trim();
    const dni8Match = text.match(/\b\d{8}\b/);
    const code14Match = text.match(/\b\d{14}\b/);
    const candidate = dni8Match ? dni8Match[0] : (code14Match ? code14Match[0] : text.replace(/\D/g, ''));
    if (!candidate || (candidate.length !== 8 && candidate.length !== 14)) return null;

    let closure = null;
    let tercio = null;
    let recovery = null;
    let studentDoc = null;

    try {
        // 1. Buscar en academic_closure_2026 por ID o studentCode
        const cDoc = await db.collection('academic_closure_2026').doc(candidate).get();
        if (cDoc.exists) {
            closure = { id: cDoc.id, ...cDoc.data() };
        } else if (candidate.length === 14) {
            const cQ = await db.collection('academic_closure_2026').where('studentCode', '==', candidate).limit(1).get();
            if (!cQ.empty) closure = { id: cQ.docs[0].id, ...cQ.docs[0].data() };
        }

        const resolvedDni = (closure && closure.dni) ? closure.dni : candidate;

        // 2. Buscar en tercio_superior_2026 y academic_recovery y students en paralelo
        const [tDoc, rDoc, sInfo] = await Promise.all([
            db.collection('tercio_superior_2026').doc(resolvedDni).get(),
            db.collection('academic_recovery').doc(resolvedDni).get(),
            resolvedDni.length === 8 ? buscarEstudianteEnBD(resolvedDni) : Promise.resolve(null)
        ]);

        if (tDoc.exists) tercio = { id: tDoc.id, ...tDoc.data() };
        if (rDoc.exists) recovery = { id: rDoc.id, ...rDoc.data() };
        if (sInfo) studentDoc = sInfo;

        if (!closure && !tercio && !recovery) return null;

        const base = closure || tercio || recovery;
        return {
            dni: resolvedDni,
            studentName: base.studentName || (studentDoc && studentDoc.studentName) || 'Estudiante',
            grade: base.grade || (studentDoc && studentDoc.grade) || '',
            section: base.section || (studentDoc && studentDoc.section) || '',
            closure,
            recovery,
            tercio,
            studentRaw: studentDoc ? studentDoc.raw : null
        };
    } catch (e) {
        console.error('Error en buscarEstudianteAcademico:', e.message);
        return null;
    }
}

function normalizePhone9(phone) {
    const digits = String(phone || '').replace(/\D/g, '');
    return digits.length >= 9 ? digits.slice(-9) : digits;
}

function validarApoderadoYSolicitud(fromPhone, parentDni, academicRecord) {
    const raw = academicRecord && academicRecord.studentRaw;
    if (!raw) return { ok: true }; // Sin ficha previa de apoderado en 'students', se valida con DNI RENIEC + solicitud expresa

    const regDni = String(raw.parentDNI || raw.parentDni || '').trim();
    const regPhone = normalizePhone9(raw.parentPhone || raw.phone || '');
    const callerPhone = normalizePhone9(fromPhone);

    const hasRegDni = /^\d{8}$/.test(regDni);
    const hasRegPhone = regPhone.length === 9;

    if (!hasRegDni && !hasRegPhone) return { ok: true };
    if (hasRegDni && String(parentDni).trim() === regDni) return { ok: true };
    if (hasRegPhone && callerPhone === regPhone) return { ok: true };

    return {
        ok: false,
        reason: 'El DNI o número de teléfono no coincide con el apoderado registrado para este estudiante.'
    };
}

function formatearReporteAcademico(rec) {
    let msg = `🎓 *CONSULTA ACADÉMICA OFICIAL 2026*\n`;
    msg += `👤 *Estudiante:* ${rec.studentName}\n`;
    msg += `🪪 *DNI/Código:* ${rec.dni}\n`;
    msg += `🏫 *Grado y Sección:* ${rec.grade} "${rec.section}"\n\n`;

    if (rec.closure) {
        const st = rec.closure.finalStatus || 'SIN REGISTRO';
        let emoji = 'ℹ️';
        let label = st;
        if (st === 'PROMOVIDO') { emoji = '✅'; label = 'PROMOVIDO DE GRADO'; }
        else if (st === 'RECUPERACION') { emoji = '⚠️'; label = 'REQUIERE RECUPERACIÓN PEDAGÓGICA'; }
        else if (st === 'REPITE') { emoji = '📌'; label = 'PERMANECE EN EL GRADO'; }
        else if (st === 'TRASLADADO') { emoji = '🔄'; label = 'TRASLADADO A OTRA I.E.'; }

        msg += `${emoji} *Situación Final:* ${label}\n`;

        const areas = (rec.recovery && Array.isArray(rec.recovery.selectedAreas) && rec.recovery.selectedAreas.length > 0)
            ? rec.recovery.selectedAreas
            : (Array.isArray(rec.closure.pendingAreas) ? rec.closure.pendingAreas : []);

        if (st === 'RECUPERACION' && areas.length > 0) {
            msg += `📚 *Áreas en Recuperación (${areas.length}):*\n`;
            areas.forEach((a, i) => { msg += `   ${i + 1}. ${a}\n`; });
        } else if (st === 'REPITE' && areas.length > 0) {
            msg += `📚 *Áreas desaprobadas:* ${areas.length}\n`;
        }
    } else {
        msg += `ℹ️ *Situación Final:* No registrada en actas 2026.\n`;
    }

    msg += `\n🏅 *Tercio Superior 2026:* `;
    if (rec.tercio) {
        msg += `¡SÍ PERTENECE! 🎉\n`;
        msg += `• *Puesto en el Grado:* N.° ${rec.tercio.rank}\n`;
        msg += `• *Promedio Oficial:* ${Number(rec.tercio.average).toFixed(3)}\n`;
    } else {
        msg += `No figura en el cuadro de Tercio Superior 2026.\n`;
    }

    msg += `\n_Información entregada previa solicitud del apoderado._\n¿Deseas realizar otra consulta?`;
    return msg;
}

// Manejador centralizado para webhooks (acepta POST en /webhook/migo, /webhook y /)
async function handleWebhook(req, res) {
    recordIncoming(req, 'Incoming webhook');

    try {
        console.log("📦 [WEBHOOK INCOMING]:", JSON.stringify(req.body, null, 2));

        const body = req.body || {};
        const data = body.data || {};
        const key = data.key || body.key || {};

        // 🛡️ Ignorar ÚNICAMENTE mensajes que el bot se envió a sí mismo
        if (key.fromMe === true || body.fromMe === true) {
            console.log("ℹ️ Mensaje ignorado: enviado por el propio bot (fromMe=true)");
            return sendOk(res, 'ignored fromMe');
        }

        // Obtener número del remitente (soporta múltiples formatos de Migo)
        let fromPhone = "";
        if (key.remoteJid) fromPhone = key.remoteJid;
        else if (body.from) fromPhone = body.from;
        else if (body.number) fromPhone = body.number;
        else if (body.phone) fromPhone = body.phone;
        else if (data.from) fromPhone = data.from;
        else if (body.sender) fromPhone = body.sender;

        // Extraer texto del mensaje
        const msg = body.message || data.message || {};
        let rawText = body.text || body.body || body.message || msg.conversation || 
                      (msg.extendedTextMessage && msg.extendedTextMessage.text) || 
                      (data.text) || "";

        if (typeof rawText === 'object') {
            rawText = rawText.text || rawText.body || rawText.conversation || "";
        }

        if (typeof fromPhone === 'string' && fromPhone.endsWith('@lid')) {
            fromPhone = fromPhone.trim();
        } else {
            fromPhone = fromPhone.toString().replace(/\D/g, '');
        }

        if (!fromPhone || !rawText) {
            console.log(`⚠️ Salida temprana - Datos incompletos: phone="${fromPhone}", text="${rawText}"`);
            return sendOk(res, 'incomplete data');
        }

        console.log(`💬 [BOT] Mensaje validado de ${fromPhone}: "${rawText}"`);

        if (!db) {
            console.error("❌ Base de datos no conectada");
            await enviarWhatsAppMigo(fromPhone, "Hola, estoy iniciando mi sistema en la nube. Por favor, reenvía tu mensaje en un instante.");
            return sendOk(res, 'db not connected');
        }

        // CARGAR O CREAR SESIÓN EN FIRESTORE
        const sessionRef = db.collection('bot_sessions').doc(fromPhone);
        const sessionDoc = await sessionRef.get();
        let session = sessionDoc.exists ? sessionDoc.data() : { state: 'START', phone: fromPhone };

        const todayDateStr = getFormattedDate(new Date());
        let lastActiveDateStr = session.lastActiveDate || null;

        if (!lastActiveDateStr && session.updatedAt) {
            try {
                const updatedDate = (session.updatedAt && typeof session.updatedAt.toDate === 'function') 
                    ? session.updatedAt.toDate() 
                    : new Date(session.updatedAt);
                lastActiveDateStr = getFormattedDate(updatedDate);
            } catch (e) {
                console.error("Error parseando updatedAt:", e.message);
            }
        }

        // CIERRE AUTOMÁTICO DIARIO DE CONVERSACIONES
        if (sessionDoc.exists && lastActiveDateStr && lastActiveDateStr !== todayDateStr) {
            console.log(`🌅 [NUEVO DÍA] Sesión expirada para ${fromPhone}. Día anterior: ${lastActiveDateStr}, Hoy: ${todayDateStr}`);

            if (session.name && session.dni) {
                session = {
                    state: 'VERIFIED',
                    phone: fromPhone,
                    dni: session.dni,
                    name: session.name,
                    chatHistory: '',
                    lastActiveDate: todayDateStr
                };

                await sessionRef.set({
                    state: 'VERIFIED',
                    dni: session.dni,
                    name: session.name,
                    chatHistory: '',
                    lastActiveDate: todayDateStr,
                    targetStudentDni: admin.firestore.FieldValue.delete(),
                    targetStudentName: admin.firestore.FieldValue.delete(),
                    targetStudentGrade: admin.firestore.FieldValue.delete(),
                    targetStudentSection: admin.firestore.FieldValue.delete(),
                    justificationDate: admin.firestore.FieldValue.delete(),
                    justificationReason: admin.firestore.FieldValue.delete(),
                    kidsList: admin.firestore.FieldValue.delete(),
                    updatedAt: admin.firestore.FieldValue.serverTimestamp()
                }, { merge: true });
            } else {
                session = { state: 'START', phone: fromPhone, lastActiveDate: todayDateStr };
                await sessionRef.set({
                    state: 'START',
                    lastActiveDate: todayDateStr,
                    updatedAt: admin.firestore.FieldValue.serverTimestamp()
                });
            }
        }

        const input = rawText.trim().toLowerCase();

        // LÓGICA DE RESETEO (CANCELAR / SALIR / MENU)
        if ((input === 'cancelar' || input === 'salir' || input === 'menu' || input === 'menú') && session.state !== 'START') {
            console.log(`🏠 [RESET] Usuario ${fromPhone} solicitó reset via: ${input}`);
            await sessionRef.set({ 
                state: 'VERIFIED', 
                lastActiveDate: todayDateStr,
                targetStudentDni: admin.firestore.FieldValue.delete(),
                targetStudentName: admin.firestore.FieldValue.delete(),
                targetStudentGrade: admin.firestore.FieldValue.delete(),
                targetStudentSection: admin.firestore.FieldValue.delete(),
                justificationDate: admin.firestore.FieldValue.delete(),
                justificationReason: admin.firestore.FieldValue.delete(),
                kidsList: admin.firestore.FieldValue.delete(),
                updatedAt: admin.firestore.FieldValue.serverTimestamp() 
            }, { merge: true });
            await enviarWhatsAppMigo(fromPhone, "✅ Trámite cancelado. He regresado al menú principal. ¿En qué más puedo ayudarte?");
            return sendOk(res, 'reset ok');
        }

        // --- ESTADO 1: SOLICITAR DNI ---
        if (session.state === 'START') {
            // Si el mensaje inicial ya contiene un DNI de estudiante o solicitud de justificación
            const detectedStudent = await buscarEstudianteEnBD(rawText);
            if (detectedStudent) {
                console.log(`🎯 Estudiante detectado en mensaje inicial: ${detectedStudent.studentName}`);
                await sessionRef.set({
                    state: 'CONFIRMING_JUSTIFICATION_STUDENT',
                    targetStudentDni: detectedStudent.dni,
                    targetStudentName: detectedStudent.studentName,
                    targetStudentGrade: detectedStudent.grade,
                    targetStudentSection: detectedStudent.section,
                    lastActiveDate: todayDateStr,
                    updatedAt: admin.firestore.FieldValue.serverTimestamp()
                }, { merge: true });

                const msj = `¡Hola! 🛡️ Soy *Genarito*, Asistente Virtual de la I.E.E. Genaro Herrera.\n\nHe identificado a tu menor hijo(a):\n👤 *${detectedStudent.studentName}*\n🎓 *${detectedStudent.grade} "${detectedStudent.section}"*\n\n¿Deseas registrar una justificación de inasistencia para él/ella? (Responde con **Sí** o **No**)`;
                await enviarWhatsAppMigo(fromPhone, msj);
                return sendOk(res, 'student detected at start');
            }

            const welcomeMsg = "¡Hola! 🛡️ Soy *Genarito*, el Asistente Virtual de la I.E.E. Genaro Herrera.\n\nPara ayudarte con cualquier trámite o información, por favor bríndame tu número de **DNI** (o el DNI del estudiante):";
            await enviarWhatsAppMigo(fromPhone, welcomeMsg);
            await sessionRef.set({ state: 'AWAITING_DNI', updatedAt: admin.firestore.FieldValue.serverTimestamp() });
            return sendOk(res, 'awaiting dni');
        }

        // --- ESTADO 2: VALIDAR DNI CON ALUMNO / RENIEC ---
        if (session.state === 'AWAITING_DNI') {
            const dniMatch = rawText.match(/\b\d{8}\b/);
            const dni = dniMatch ? dniMatch[0] : rawText.trim().replace(/\D/g, '');

            if (!dni || dni.length !== 8) {
                if (input.includes('justif') || input.includes('falta')) {
                    await sessionRef.set({ state: 'AWAITING_JUSTIFICATION_DNI', updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
                    await enviarWhatsAppMigo(fromPhone, "Perfecto. 📝 Vamos a registrar una justificación.\n\nPor favor, bríndame el **DNI de 8 dígitos del estudiante**:");
                    return sendOk(res, 'switch to justification');
                }
                if (input.includes('asist')) {
                    await sessionRef.set({ state: 'AWAITING_ATTENDANCE_DNI', updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
                    await enviarWhatsAppMigo(fromPhone, "Perfecto. 🛡️ Para consultar asistencia, por favor bríndame el **DNI de 8 dígitos del estudiante**:");
                    return sendOk(res, 'switch to attendance');
                }
                if (input.includes('tercio') || input.includes('situacion') || input.includes('situación') || input.includes('recuperacion') || input.includes('recuperación') || input.includes('merito') || input.includes('mérito')) {
                    await sessionRef.set({ state: 'AWAITING_ACADEMIC_PARENT_DNI', updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
                    await enviarWhatsAppMigo(fromPhone, "🎓 Para consultar *Situación Final, Recuperación o Tercio Superior 2026*, es necesaria la solicitud previa del apoderado.\n\nPor favor, indícame tu número de **DNI de apoderado (8 dígitos)**:");
                    return sendOk(res, 'switch to academic');
                }

                await enviarWhatsAppMigo(fromPhone, "⚠️ Por favor, indícame un número de **DNI de 8 dígitos** para poder identificarte o buscar al estudiante:");
                return sendOk(res, 'invalid dni format');
            }

            // 1. Primero verificar si el DNI corresponde a un ESTUDIANTE del colegio en Firestore
            const student = await buscarEstudianteEnBD(dni);
            if (student) {
                console.log(`🎓 DNI corresponde a estudiante: ${student.studentName}`);
                const greetMsg = `¡Hola! He identificado al estudiante *${student.studentName}* (${student.grade}° "${student.section}"). ✅\n\nSoy *Genarito*, Asistente Virtual de la I.E.E. Genaro Herrera.\n\n¿En qué puedo ayudarte hoy?\n• Registrar una *Justificación* (escribe *"justificar"*)\n• Consultar *Asistencia* (escribe *"asistencia"*)\n• Consultar *Situación Final, Recuperación o Tercio Superior 2026* (escribe *"situación"* o *"tercio"*)\n• Consultar *Tutores* o *Horarios* (ej: *"¿Quién es el tutor de ${student.grade}${student.section}?"*)\n• Consultar costos de trámites (escribe *"tarifario"*)`;
                await enviarWhatsAppMigo(fromPhone, greetMsg);

                await sessionRef.set({
                    state: 'VERIFIED',
                    dni: dni,
                    name: student.studentName,
                    targetStudentDni: dni,
                    targetStudentName: student.studentName,
                    targetStudentGrade: student.grade,
                    targetStudentSection: student.section,
                    lastActiveDate: todayDateStr,
                    updatedAt: admin.firestore.FieldValue.serverTimestamp()
                });
                return sendOk(res, 'student dni verified');
            }

            // 2. Si no es estudiante, consultar en RENIEC (Migo API) por el apoderado
            let fullName = "";
            try {
                const dniRes = await fetch(`https://api.migo.pe/api/v2/dni/${dni}`, {
                    method: 'GET',
                    headers: { 
                        'Authorization': `Bearer ${MIGO_DNI_TOKEN}`, 
                        'Accept': 'application/json' 
                    }
                });
                const dniData = await dniRes.json();
                console.log("🔍 [API DNI RESPUESTA]:", JSON.stringify(dniData));
                if (dniData.success && dniData.nombre) {
                    fullName = dniData.nombre;
                }
            } catch (apiErr) {
                console.error("⚠️ Error consultando API Migo DNI:", apiErr.message);
            }

            if (fullName) {
                const greetMsg = `¡Hola, Sr(a). *${fullName}*! ✅ Identidad verificada.\n\nSoy *Genarito*, Asistente Virtual de la I.E.E. Genaro Herrera.\n\n¿En qué puedo ayudarte hoy?\n• Registrar una *Justificación* (escribe *"justificar"*)\n• Consultar *Asistencia* (escribe *"asistencia"*)\n• Consultar *Situación Final, Recuperación o Tercio Superior 2026* (escribe *"situación"* o *"tercio"*)\n• Consultar *Tutores* o *Horarios* (ej: "¿Quién es el tutor de 1A?")\n• Consultar costos de trámites (escribe *"tarifario"*)`;
                await enviarWhatsAppMigo(fromPhone, greetMsg);

                await sessionRef.set({
                    state: 'VERIFIED',
                    dni: dni,
                    parentDni: dni,
                    parentName: fullName,
                    name: fullName,
                    lastActiveDate: todayDateStr,
                    updatedAt: admin.firestore.FieldValue.serverTimestamp()
                });
            } else {
                // Fallback: Aceptar el DNI de 8 dígitos para no bloquear nunca al apoderado
                const greetMsg = `¡Hola! ✅ DNI *${dni}* registrado correctamente.\n\nSoy *Genarito*, Asistente Virtual de la I.E.E. Genaro Herrera.\n\n¿En qué puedo ayudarte hoy?\n• Registrar una *Justificación* (escribe *"justificar"*)\n• Consultar *Asistencia* (escribe *"asistencia"*)\n• Consultar *Situación Final, Recuperación o Tercio Superior 2026* (escribe *"situación"* o *"tercio"*)\n• Consultar *Tutores* o *Horarios* (ej: "¿Quién es el tutor de 1A?")\n• Consultar costos de trámites (escribe *"tarifario"*)`;
                await enviarWhatsAppMigo(fromPhone, greetMsg);

                await sessionRef.set({
                    state: 'VERIFIED',
                    dni: dni,
                    parentDni: dni,
                    parentName: 'Familia GH',
                    name: 'Familia GH',
                    lastActiveDate: todayDateStr,
                    updatedAt: admin.firestore.FieldValue.serverTimestamp()
                });
            }

            return sendOk(res, 'dni processed');
        }

        // --- ESTADO 3: ATENCIÓN AL USUARIO VERIFICADO ---
        if (session.state === 'VERIFIED') {
            await refreshCacheIfNeeded();

            const saludos = ['hola', 'buenos dias', 'buenos días', 'buenas', 'que tal', 'qué tal', 'buenas tardes', 'buenas noches', 'genarito', 'buen dia', 'buen día', 'ayuda', 'inicio'];
            if (saludos.includes(input)) {
                const saludoMsg = `¡Hola de nuevo, Sr(a). *${session.name || ''}*! ☀️\n\nSoy *Genarito*, el Asistente Virtual de la I.E.E. Genaro Herrera. ¿En qué le puedo ayudar hoy?\n\n• Consultar *Tutores* o *Horarios* (ej: *"¿Quién es el tutor de 1A?"*)\n• Registrar una *Justificación* (escribe *"justificar"*)\n• Consultar *Asistencia* (escribe *"asistencia"*)\n• Consultar *Situación Final, Recuperación o Tercio Superior 2026* (escribe *"situación"* o *"tercio"*)\n• Consultar costos de trámites (escribe *"tarifario"*)\n\n¿Qué información necesita?`;
                await enviarWhatsAppMigo(fromPhone, saludoMsg);
                return sendOk(res, 'saludo ok');
            }

            // Consulta Académica (Situación Final / Recuperación / Tercio Superior 2026) - Previa solicitud del apoderado
            const isAcademicQuery = /\b(tercio|merito|mérito|puesto|promedio|situacion|situación|recuperacion|recuperación|promovido|repite|permanece|acta|boleta|academico|académico|orden de merito|orden de mérito)\b/i.test(input);
            if (isAcademicQuery) {
                const hasParentDni = session.parentDni && /^\d{8}$/.test(session.parentDni) && session.parentDni !== session.targetStudentDni;
                const verifiedParentDni = hasParentDni ? session.parentDni : ((session.dni && /^\d{8}$/.test(session.dni) && session.dni !== session.targetStudentDni) ? session.dni : null);

                if (!verifiedParentDni) {
                    await sessionRef.set({
                        state: 'AWAITING_ACADEMIC_PARENT_DNI',
                        updatedAt: admin.firestore.FieldValue.serverTimestamp()
                    }, { merge: true });
                    await enviarWhatsAppMigo(fromPhone, "🎓 Para entregar información sobre *Situación Final, Recuperación o Tercio Superior 2026*, se requiere la solicitud expresa del apoderado.\n\nPor favor, indícame tu número de **DNI de apoderado (8 dígitos)**:");
                    return sendOk(res, 'awaiting academic parent dni');
                }

                // Verificar si el mensaje ya trae un DNI/código del estudiante o ya existe en sesión
                const inlineRec = await buscarEstudianteAcademico(rawText);
                const studentTarget = inlineRec || (session.targetStudentDni ? await buscarEstudianteAcademico(session.targetStudentDni) : null);

                if (studentTarget) {
                    await sessionRef.set({
                        state: 'CONFIRMING_ACADEMIC_REQUEST',
                        parentDni: verifiedParentDni,
                        academicTargetDni: studentTarget.dni,
                        academicTargetName: studentTarget.studentName,
                        academicTargetGrade: studentTarget.grade,
                        academicTargetSection: studentTarget.section,
                        updatedAt: admin.firestore.FieldValue.serverTimestamp()
                    }, { merge: true });
                    await enviarWhatsAppMigo(fromPhone, `📋 *Solicitud de Apoderado (DNI ${verifiedParentDni})*\n\nEstudiante: *${studentTarget.studentName}* (${studentTarget.grade} "${studentTarget.section}")\n\n¿Confirmas tu solicitud como apoderado para recibir su *Situación Final, Recuperación y Tercio Superior 2026*? (Responde **Sí** o **No**)`);
                    return sendOk(res, 'confirming academic request');
                }

                await sessionRef.set({
                    state: 'AWAITING_ACADEMIC_STUDENT_DNI',
                    parentDni: verifiedParentDni,
                    updatedAt: admin.firestore.FieldValue.serverTimestamp()
                }, { merge: true });
                await enviarWhatsAppMigo(fromPhone, `✅ Apoderado identificado (DNI *${verifiedParentDni}*).\n\nPor favor, indícame el **DNI (8 dígitos)** o **Código de Estudiante** de tu menor hijo(a) para consultar su *Situación Final y Tercio Superior 2026*:`);
                return sendOk(res, 'awaiting academic student dni');
            }

            // Justificaciones
            if (rawText.toLowerCase().includes('justificar') || rawText.toLowerCase().includes('justificación') || rawText.toLowerCase().includes('justificacion')) {
                if (session.targetStudentDni && session.targetStudentName) {
                    await sessionRef.set({ 
                        state: 'AWAITING_JUSTIFICATION_DATE',
                        updatedAt: admin.firestore.FieldValue.serverTimestamp() 
                    }, { merge: true });
                    const gradSec = (session.targetStudentGrade || session.targetStudentSection) ? ` (${session.targetStudentGrade}° "${session.targetStudentSection}")` : '';
                    await enviarWhatsAppMigo(fromPhone, `Perfecto. 📝 Vamos a registrar la justificación de *${session.targetStudentName}*${gradSec}.\n\n¿Para qué fecha es la justificación? 📅\n\nResponde con **Hoy**, **Ayer** o escribe la fecha específica (ej: 24 de noviembre):`);
                    return sendOk(res, 'justification date direct');
                }

                await sessionRef.set({ 
                    state: 'AWAITING_JUSTIFICATION_DNI',
                    updatedAt: admin.firestore.FieldValue.serverTimestamp() 
                }, { merge: true });
                await enviarWhatsAppMigo(fromPhone, "Perfecto. 📝 Vamos a registrar una justificación.\n\nPor favor, bríndame el **DNI del estudiante** que deseas justificar:");
                return sendOk(res, 'awaiting justification dni');
            }

            // Asistencia
            if (rawText.toLowerCase().includes('asistencia') || rawText.toLowerCase().includes('asistio') || rawText.toLowerCase().includes('asistió')) {
                if (session.targetStudentDni && session.targetStudentName) {
                    await sessionRef.set({ 
                        state: 'AWAITING_ATTENDANCE_OPTION',
                        updatedAt: admin.firestore.FieldValue.serverTimestamp() 
                    }, { merge: true });
                    const msj = `He encontrado a: *${session.targetStudentName}*.\n\n¿Qué información deseas?\n\n1. Ver reporte de asistencia QR (Hoy/Ayer).\n2. Ayuda para instalar la App en mi celular.`;
                    await enviarWhatsAppMigo(fromPhone, msj);
                    return sendOk(res, 'attendance options direct');
                }

                await sessionRef.set({ 
                    state: 'AWAITING_ATTENDANCE_DNI',
                    updatedAt: admin.firestore.FieldValue.serverTimestamp() 
                }, { merge: true });
                await enviarWhatsAppMigo(fromPhone, "Perfecto. 🛡️ Para consultar la asistencia, por favor bríndame el **DNI del estudiante**:");
                return sendOk(res, 'awaiting attendance dni');
            }

            // Tarifario directo
            if (input.includes('tarifario') || input.includes('costo') || input.includes('costos') || input.includes('precio') || input.includes('precios') || input.includes('tramite') || input.includes('trámite')) {
                let textFees = "📋 *TARIFARIO DE TRÁMITES INSTITUCIONALES (2026):*\n\n";
                if (aiMemoryCache.feesList && aiMemoryCache.feesList.length > 0) {
                    aiMemoryCache.feesList.forEach(f => {
                        textFees += `• *${f.name}*: S/ ${f.price}${f.notes ? ' (' + f.notes + ')' : ''}\n`;
                    });
                } else {
                    textFees += "• Certificado de Estudios: S/ 10.00\n• Constancia de Matrícula: Gratuito\n• Traslado de Matrícula: S/ 15.00\n";
                }
                textFees += "\n¿Deseas ayuda con algún trámite específico?";
                await enviarWhatsAppMigo(fromPhone, textFees);
                return sendOk(res, 'tarifario direct');
            }

            // Si el usuario escribe solo "tutor" o "tutores" sin grado
            if (input === 'tutor' || input === 'tutores' || input === 'tutora' || input === 'quien es el tutor' || input === 'quién es el tutor') {
                const listMsg = `🎓 *CONSULTA DE TUTORES 2026*\n\nPor favor, escribe el aula que deseas consultar. Por ejemplo:\n• *1A*, *2B*, *3C*, *4B*, *5A*\n\n¿De qué grado y sección necesitas el tutor?`;
                await enviarWhatsAppMigo(fromPhone, listMsg);
                return sendOk(res, 'ask grade for tutor');
            }

            // Consulta directa de Grado y Sección (ej: "4B", "tutor de 4B", "4 b", "horario de 4B")
            const matchGrade = input.match(/(?:tutor(?:a)?\s*(?:de)?\s*)?([1-5])\s*(?:grado|°|º|\/)?\s*([a-g])\b/i);
            if (matchGrade) {
                const gradeNum = matchGrade[1];
                const sec = matchGrade[2].toUpperCase();
                const foundTutor = aiMemoryCache.staffList.find(t => String(t.grade).trim() === gradeNum && String(t.section).trim().toUpperCase() === sec);
                
                let answer = `🎓 *Información de ${gradeNum}° "${sec}" (IEE Genaro Herrera):*\n\n`;
                if (foundTutor) {
                    answer += `👤 *Tutor(a):* ${foundTutor.teacherName}\n📞 *Teléfono:* ${foundTutor.phone || 'No registrado'}\n\n`;
                }

                const courses = aiMemoryCache.schedulesList.filter(s => String(s.grade).trim() === gradeNum && String(s.section).trim().toUpperCase() === sec);
                if (courses.length > 0) {
                    answer += `📚 *Docentes del Aula:*\n`;
                    courses.slice(0, 10).forEach(c => {
                        answer += `• *${c.subject}*: ${c.teacherName}\n`;
                    });
                }
                answer += `\n¿Deseas consultar otro grado o registrar una justificación?`;
                await enviarWhatsAppMigo(fromPhone, answer);
                return sendOk(res, 'grade direct info');
            }

            // Consulta con Gemini AI
            let responseAI = "";
            const prompt = `
                Eres *Genarito*, el Asistente Virtual oficial de la I.E.E. Genaro Herrera (IEE G.H.).
                Tu objetivo es ayudar a padres y alumnos con información exacta sobre horarios, docentes y trámites.
                ESTÁS HABLANDO CON: ${session.name} (DNI ${session.dni}).
                
                CONOCIMIENTO DISPONIBLE:
                ${aiMemoryCache.compiledContext}
                
                REGLAS CRÍTICAS DE PRECISIÓN:
                1. NUNCA adivines un profesor, curso o tutor. Usa ÚNICAMENTE la base de datos entregada arriba.
                2. Si te preguntan "¿Quién le enseña Sociales a mi hijo?" debes responder SIEMPRE preguntando: "¿De qué grado y sección, por favor?".
                3. Si te preguntan por "Certificados de Estudios", debes responder SIEMPRE preguntando: "¿De qué años necesitas el certificado?".
                4. Responde de forma cordial, paciente e inteligente. Tienes historial de conversación.
                5. IMPORTANTE: Si el usuario quiere JUSTIFICAR una falta, instrúyele que escriba la palabra "justificar".
                6. IMPORTANTE: Si el usuario quiere saber la ASISTENCIA, instrúyele que escriba la palabra "asistencia".
                7. IMPORTANTE: Si el usuario pregunta por notas finales, situación final, recuperación pedagógica, promovidos o Tercio Superior, instrúyele que escriba la palabra "situación" o "tercio" (previa solicitud del apoderado).
                8. FALLBACK: Si no sabes algo no listado, responde EXACTAMENTE: "No tengo esa información, pero daré aviso a mis colaboradores para su implementación."
                
                HISTORIAL RECIENTE DE LA CONVERSACIÓN:
                ${session.chatHistory || "No hay mensajes anteriores."}
                
                PREGUNTA DEL USUARIO: ${rawText}
            `;

            if (GEMINI_API_KEY && GEMINI_API_KEY.length > 10) {
                try {
                    console.log("📝 Consultando Gemini Flash...");
                    const aiResponse = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${GEMINI_API_KEY}`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            contents: [{ parts: [{ text: prompt }] }]
                        })
                    });

                    const aiData = await aiResponse.json();
                    if (aiData.candidates && aiData.candidates[0] && aiData.candidates[0].content) {
                        responseAI = aiData.candidates[0].content.parts[0].text;
                    } else if (aiData.error) {
                        console.error("❌ Error de Gemini API:", aiData.error);
                    }
                } catch (aiErr) {
                    console.error("❌ Error fetch Gemini:", aiErr.message);
                }
            }

            // Fallback inteligente si no hay respuesta de Gemini
            if (!responseAI) {
                responseAI = `Hola, Sr(a). *${session.name || ''}*. Puedo ayudarte con las siguientes consultas del colegio:\n\n• *Tutores y Horarios*: Escribe por ejemplo *"¿Quién es el tutor de 1A?"* o *"horario de 2B"*\n• *Justificaciones*: Escribe *"justificar"*\n• *Asistencia*: Escribe *"asistencia"*\n• *Situación Final / Tercio Superior 2026*: Escribe *"situación"* o *"tercio"*\n• *Costos de Trámites*: Escribe *"tarifario"*\n\n¿De qué grado o trámite deseas consultar?`;
            }

            let newHistory = (session.chatHistory || "") + `\nUsuario: ${rawText}\nBot: ${responseAI}\n`;
            if (newHistory.length > 1500) newHistory = newHistory.substring(newHistory.length - 1500);

            await sessionRef.set({ 
                chatHistory: newHistory,
                lastActiveDate: todayDateStr,
                updatedAt: admin.firestore.FieldValue.serverTimestamp()
            }, { merge: true });

            await enviarWhatsAppMigo(fromPhone, responseAI);
            return sendOk(res, 'ai responded');
        }

        // --- FLUJO DE JUSTIFICACIONES ---
        if (session.state === 'AWAITING_JUSTIFICATION_DNI') {
            console.log(`🔍 Buscando estudiante para justificación desde input: "${rawText}"`);
            const s = await buscarEstudianteEnBD(rawText);

            if (!s) {
                await enviarWhatsAppMigo(fromPhone, "😔 No encontré a ningún estudiante con ese DNI en la base del colegio. Por favor, verifica el número de 8 dígitos y envíalo nuevamente:");
                return sendOk(res, 'student not found');
            }

            const studentName = s.studentName;
            const studentGrade = s.grade;
            const studentSection = s.section;

            await sessionRef.set({ 
                state: 'CONFIRMING_JUSTIFICATION_STUDENT',
                targetStudentDni: s.dni,
                targetStudentName: studentName,
                targetStudentGrade: studentGrade,
                targetStudentSection: studentSection,
                updatedAt: admin.firestore.FieldValue.serverTimestamp() 
            }, { merge: true });

            const msj = `He encontrado a:\n👤 *${studentName}*\n🎓 *${studentGrade} "${studentSection}"*\n\n¿Es correcto? (Responde con **Sí** o **No**)`;
            await enviarWhatsAppMigo(fromPhone, msj);
            return sendOk(res, 'confirming student');
        }

        if (session.state === 'CONFIRMING_JUSTIFICATION_STUDENT') {
            const resp = rawText.toLowerCase();
            if (resp.includes('si') || resp.includes('sí')) {
                await sessionRef.set({ 
                    state: 'AWAITING_JUSTIFICATION_DATE',
                    updatedAt: admin.firestore.FieldValue.serverTimestamp() 
                }, { merge: true });
                await enviarWhatsAppMigo(fromPhone, "¿Para qué fecha es la justificación? 📅\n\nResponde con **Hoy**, **Ayer** o escribe la fecha específica (ej: 14 de abril).");
            } else {
                await sessionRef.set({ 
                    state: 'AWAITING_JUSTIFICATION_DNI',
                    updatedAt: admin.firestore.FieldValue.serverTimestamp() 
                }, { merge: true });
                await enviarWhatsAppMigo(fromPhone, "Entendido. Por favor, bríndame el **DNI correcto** del estudiante:");
            }
            return sendOk(res, 'date confirmation processed');
        }

        if (session.state === 'AWAITING_JUSTIFICATION_DATE') {
            let targetDate = "";
            const inputDate = rawText.toLowerCase().trim();
            const now = new Date();
            
            if (inputDate === 'hoy') {
                targetDate = getFormattedDate(now);
            } else if (inputDate === 'ayer') {
                const yesterday = new Date(now.getTime() - 86400000);
                targetDate = getFormattedDate(yesterday);
            } else {
                targetDate = getFormattedDate(now);
            }

            await sessionRef.set({ 
                state: 'AWAITING_JUSTIFICATION_REASON',
                justificationDate: targetDate,
                updatedAt: admin.firestore.FieldValue.serverTimestamp() 
            }, { merge: true });
            await enviarWhatsAppMigo(fromPhone, `Entendido, para el día **${targetDate}**. Ahora, por favor escribe el **motivo** de la inasistencia:`);
            return sendOk(res, 'reason requested');
        }

        if (session.state === 'AWAITING_JUSTIFICATION_REASON') {
            const reason = rawText.trim();
            await sessionRef.set({ 
                state: 'AWAITING_JUSTIFICATION_EVIDENCE',
                justificationReason: reason,
                updatedAt: admin.firestore.FieldValue.serverTimestamp() 
            }, { merge: true });
            await enviarWhatsAppMigo(fromPhone, "✅ Motivo registrado. Por último, si tienes una **foto de la evidencia** (receta médica, constancia, etc.), envíala ahora.\n\nSi no tienes una foto, solo escribe la palabra: **Listo**.");
            return sendOk(res, 'evidence requested');
        }

        if (session.state === 'AWAITING_JUSTIFICATION_EVIDENCE') {
            const mediaUrl = (req.body.data && req.body.data.message && req.body.data.message.mediaUrl) || null;
            const todayStr = session.justificationDate || getFormattedDate(new Date());
            const justifId = `BOT_${new Date().getTime()}_${session.targetStudentDni}`;

            await db.collection('justificantes').doc(justifId).set({
                studentDni: session.targetStudentDni,
                studentName: session.targetStudentName,
                grade: session.targetStudentGrade,
                section: session.targetStudentSection,
                date: todayStr,
                reason: session.justificationReason,
                evidenceUrl: mediaUrl,
                status: 'pending_review',
                parentPhone: fromPhone,
                parentDni: session.dni,
                parentName: session.name,
                assistant: 'Genarito Cloud',
                timestamp: admin.firestore.FieldValue.serverTimestamp(),
                source: 'whatsapp'
            });

            await sessionRef.set({ 
                state: 'VERIFIED', 
                updatedAt: admin.firestore.FieldValue.serverTimestamp() 
            }, { merge: true });

            const msjFinal = `⭐ ¡Listo! Hemos recibido la justificación de *${session.targetStudentName}*.\n\nLa Coordinación de TOE revisará la información. Te avisaremos por este medio cuando sea aprobada. 🛡️`;
            await enviarWhatsAppMigo(fromPhone, msjFinal);
            return sendOk(res, 'justification completed');
        }

        // --- FLUJO DE CONSULTA DE ASISTENCIA ---
        if (session.state === 'AWAITING_ATTENDANCE_DNI') {
            console.log(`🔍 Buscando estudiante para asistencia desde input: "${rawText}"`);
            const s = await buscarEstudianteEnBD(rawText);

            if (!s) {
                await enviarWhatsAppMigo(fromPhone, "😔 No encontré a ningún estudiante con ese DNI en la base del colegio. Por favor, verifica el número de 8 dígitos y envíalo nuevamente:");
                return sendOk(res, 'attendance student not found');
            }

            const studentName = s.studentName;
            await sessionRef.set({ 
                state: 'AWAITING_ATTENDANCE_OPTION',
                targetStudentDni: s.dni,
                targetStudentName: studentName,
                updatedAt: admin.firestore.FieldValue.serverTimestamp() 
            }, { merge: true });

            const msj = `He encontrado a: *${studentName}*.\n\n¿Qué información deseas?\n\n1. Ver reporte de asistencia QR (Hoy/Ayer).\n2. Ayuda para instalar la App en mi celular.`;
            await enviarWhatsAppMigo(fromPhone, msj);
            return sendOk(res, 'attendance options sent');
        }

        if (session.state === 'AWAITING_ATTENDANCE_OPTION') {
            const opt = rawText.trim().toLowerCase();
            
            if (opt === '1' || opt.includes('asistencia') || opt.includes('reporte')) {
                const dniStr = String(session.targetStudentDni || '').trim();
                const dniNum = parseInt(dniStr, 10);
                let records = [];

                try {
                    const snap1 = await db.collection('attendance').where('dni', '==', dniStr).get();
                    snap1.forEach(doc => records.push({ id: doc.id, ...doc.data() }));

                    if (!isNaN(dniNum)) {
                        const snap2 = await db.collection('attendance').where('dni', '==', dniNum).get();
                        snap2.forEach(doc => {
                            if (!records.some(r => r.id === doc.id)) {
                                records.push({ id: doc.id, ...doc.data() });
                            }
                        });
                    }
                } catch (qErr) {
                    console.error('⚠️ Error consultando asistencia:', qErr.message);
                }

                if (records.length === 0) {
                    await enviarWhatsAppMigo(fromPhone, `El estudiante *${session.targetStudentName}* no registra asistencias recientes en el sistema QR todavía.`);
                } else {
                    records.sort((a, b) => {
                        const tA = (a.timestamp && typeof a.timestamp.toMillis === 'function') 
                            ? a.timestamp.toMillis() 
                            : (a.timestamp && a.timestamp._seconds ? a.timestamp._seconds * 1000 : 0);
                        const tB = (b.timestamp && typeof b.timestamp.toMillis === 'function') 
                            ? b.timestamp.toMillis() 
                            : (b.timestamp && b.timestamp._seconds ? b.timestamp._seconds * 1000 : 0);
                        return tB - tA;
                    });

                    const recent = records.slice(0, 2);
                    let report = `📊 *Reporte de Asistencia:* ${session.targetStudentName}\n\n`;
                    recent.forEach(d => {
                        const typeStr = (d.type || 'registro').toLowerCase();
                        const emoji = typeStr === 'ingreso' ? '📥' : '📤';
                        report += `${emoji} *${typeStr.toUpperCase()}*\n📅 Fecha: ${d.displayDate || 'Hoy'}\n⏰ Hora: ${d.displayTime || '---'}\n`;
                        if (d.status) report += `📍 Estado: ${d.status}\n`;
                        report += '\n';
                    });
                    report += "¿En qué más puedo ayudarte? (Escribe 'salir' para volver al menú principal)";
                    await enviarWhatsAppMigo(fromPhone, report);
                }
                await sessionRef.set({ state: 'VERIFIED' }, { merge: true });
            } else if (opt === '2' || opt.includes('app') || opt.includes('instalar')) {
                const manual = `📱 *INSTALACIÓN DE APP DE ALERTAS GH*\n\n*1.* Entra a: https://alertas.ieegenaroherrera.com\n*2.* Dale en *INSTALAR APP GRATUITA*.\n*3.* Espera un minuto, la app saldrá en tu pantalla como *ALERTAS GENARO*.\n*4.* Abre la APP y dale en *ACTIVAR ALERTAS GH* (Cuadro amarillo) y luego en *PERMITIR NOTIFICACIONES*.\n*5.* El botón cambiará a *SISTEMA ACTIVADO* (Verde).\n*6.* Pon el DNI de tu estudiante. Su nombre saldrá automáticamente.\n*7.* Dale en el botón *ESTE ES MI HIJO(A)-VINCULAR* (Amarillo).\n*8.* ¡Listo! Podrás ver su Récord de Asistencia, Incidencias y Comunicados.\n\nOJO: Esta app es más rápida y segura que WhatsApp. ¿Deseas ayuda con algo más?`;
                await enviarWhatsAppMigo(fromPhone, manual);
                await sessionRef.set({ state: 'VERIFIED' }, { merge: true });
            } else {
                await enviarWhatsAppMigo(fromPhone, "⚠️ Por favor, elige una opción válida: *1* para asistencia o *2* para ayuda con la App.");
            }
            return sendOk(res, 'attendance option finished');
        }

        // --- FLUJO DE CONSULTA ACADÉMICA (SITUACIÓN FINAL / RECUPERACIÓN / TERCIO SUPERIOR) ---
        if (session.state === 'AWAITING_ACADEMIC_PARENT_DNI') {
            const dniMatch = rawText.match(/\b\d{8}\b/);
            const parentDni = dniMatch ? dniMatch[0] : rawText.trim().replace(/\D/g, '');
            if (!parentDni || parentDni.length !== 8) {
                await enviarWhatsAppMigo(fromPhone, "⚠️ Por favor, indícame un número de **DNI de apoderado válido (8 dígitos)**:");
                return sendOk(res, 'invalid academic parent dni');
            }

            let parentName = session.parentName || session.name || 'Apoderado GH';
            try {
                const dniRes = await fetch(`https://api.migo.pe/api/v2/dni/${parentDni}`, {
                    method: 'GET',
                    headers: { 'Authorization': `Bearer ${MIGO_DNI_TOKEN}`, 'Accept': 'application/json' }
                });
                const dniData = await dniRes.json();
                if (dniData.success && dniData.nombre) parentName = dniData.nombre;
            } catch (e) {}

            if (session.targetStudentDni) {
                const studentTarget = await buscarEstudianteAcademico(session.targetStudentDni);
                if (studentTarget) {
                    await sessionRef.set({
                        state: 'CONFIRMING_ACADEMIC_REQUEST',
                        parentDni,
                        parentName,
                        academicTargetDni: studentTarget.dni,
                        academicTargetName: studentTarget.studentName,
                        academicTargetGrade: studentTarget.grade,
                        academicTargetSection: studentTarget.section,
                        updatedAt: admin.firestore.FieldValue.serverTimestamp()
                    }, { merge: true });
                    await enviarWhatsAppMigo(fromPhone, `✅ Apoderado: *${parentName}* (DNI *${parentDni}*)\n👤 Estudiante: *${studentTarget.studentName}* (${studentTarget.grade} "${studentTarget.section}")\n\n¿Confirmas tu solicitud como apoderado para recibir su *Situación Final, Recuperación y Tercio Superior 2026*? (Responde **Sí** o **No**)`);
                    return sendOk(res, 'confirming academic request after parent dni');
                }
            }

            await sessionRef.set({
                state: 'AWAITING_ACADEMIC_STUDENT_DNI',
                parentDni,
                parentName,
                updatedAt: admin.firestore.FieldValue.serverTimestamp()
            }, { merge: true });
            await enviarWhatsAppMigo(fromPhone, `✅ Apoderado identificado: *${parentName}* (DNI *${parentDni}*).\n\nAhora por favor bríndame el **DNI (8 dígitos)** o **Código de Estudiante** de tu menor hijo(a):`);
            return sendOk(res, 'awaiting academic student dni');
        }

        if (session.state === 'AWAITING_ACADEMIC_STUDENT_DNI') {
            const studentTarget = await buscarEstudianteAcademico(rawText);
            if (!studentTarget) {
                await enviarWhatsAppMigo(fromPhone, "😔 No encontré a ningún estudiante con ese DNI o código en las actas 2026. Verifica el número e inténtalo nuevamente (o escribe *cancelar*):");
                return sendOk(res, 'academic student not found');
            }

            await sessionRef.set({
                state: 'CONFIRMING_ACADEMIC_REQUEST',
                academicTargetDni: studentTarget.dni,
                academicTargetName: studentTarget.studentName,
                academicTargetGrade: studentTarget.grade,
                academicTargetSection: studentTarget.section,
                updatedAt: admin.firestore.FieldValue.serverTimestamp()
            }, { merge: true });

            await enviarWhatsAppMigo(fromPhone, `📋 *Confirmación de Solicitud del Apoderado*\n\n👤 Estudiante: *${studentTarget.studentName}*\n🎓 Grado y Sección: *${studentTarget.grade} "${studentTarget.section}"*\n\n¿Confirmas tu solicitud como apoderado para recibir su *Situación Final, Recuperación y Tercio Superior 2026*? (Responde **Sí** o **No**)`);
            return sendOk(res, 'confirming academic student');
        }

        if (session.state === 'CONFIRMING_ACADEMIC_REQUEST') {
            const resp = rawText.trim().toLowerCase();
            if (resp.includes('si') || resp.includes('sí')) {
                const studentTarget = await buscarEstudianteAcademico(session.academicTargetDni || session.targetStudentDni);
                if (!studentTarget) {
                    await sessionRef.set({ state: 'VERIFIED' }, { merge: true });
                    await enviarWhatsAppMigo(fromPhone, "😔 No se pudo recuperar el registro académico. Intenta nuevamente escribiendo *situación* o *tercio*.");
                    return sendOk(res, 'academic record missing');
                }

                const authCheck = validarApoderadoYSolicitud(fromPhone, session.parentDni || session.dni, studentTarget);
                if (!authCheck.ok) {
                    await sessionRef.set({ state: 'VERIFIED' }, { merge: true });
                    await enviarWhatsAppMigo(fromPhone, `⚠️ *Acceso Denegado:* ${authCheck.reason}\n\nPor privacidad de los estudiantes, esta información solo puede ser entregada al apoderado titular registrado.`);
                    return sendOk(res, 'academic parent mismatch');
                }

                const reportMsg = formatearReporteAcademico(studentTarget);
                try {
                    await db.collection('academic_queries_log').add({
                        parentPhone: fromPhone,
                        parentDni: session.parentDni || session.dni || '',
                        parentName: session.parentName || session.name || '',
                        studentDni: studentTarget.dni,
                        studentName: studentTarget.studentName,
                        grade: studentTarget.grade,
                        section: studentTarget.section,
                        inTercio: !!studentTarget.tercio,
                        finalStatus: studentTarget.closure ? studentTarget.closure.finalStatus : null,
                        source: 'genarito_whatsapp',
                        timestamp: admin.firestore.FieldValue.serverTimestamp()
                    });
                } catch (logErr) {
                    console.error('⚠️ Error logging academic query:', logErr.message);
                }

                await sessionRef.set({
                    state: 'VERIFIED',
                    targetStudentDni: studentTarget.dni,
                    targetStudentName: studentTarget.studentName,
                    targetStudentGrade: studentTarget.grade,
                    targetStudentSection: studentTarget.section,
                    updatedAt: admin.firestore.FieldValue.serverTimestamp()
                }, { merge: true });

                await enviarWhatsAppMigo(fromPhone, reportMsg);
                return sendOk(res, 'academic report sent');
            } else {
                await sessionRef.set({ state: 'VERIFIED', updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
                await enviarWhatsAppMigo(fromPhone, "Solicitud cancelada. ¿En qué más puedo ayudarte?");
                return sendOk(res, 'academic request cancelled');
            }
        }

        return sendOk(res, 'end reached');
    } catch (error) {
        console.error('❌ Error en procesamiento de Webhook:', error.message);
        return sendOk(res, 'error caught');
    }
}

// Escuchar en todas las variantes posibles de endpoint y subrutas (incluyendo /messages-upsert)
app.all('/webhook/migo*', handleWebhook);
app.all('/webhook*', handleWebhook);
app.all('/api/webhook*', handleWebhook);
app.all('/messages-upsert*', handleWebhook);
app.post('*', handleWebhook);

if (!process.env.VERCEL) {
    app.listen(PORT, () => {
        console.log(`🚀 Servidor Genarito Cloud escuchando en el puerto ${PORT}`);
        console.log(`📡 Endpoints habilitados: /webhook/migo, /webhook, /api/webhook, /`);
    });
}

module.exports = app;
