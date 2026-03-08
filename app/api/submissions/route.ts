import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import mysql from "mysql2/promise";

// Force Node.js runtime — required for fs module and globalThis persistence.
// Without this, Next.js may use the Edge runtime where fs is unavailable.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic'; // never cache GET responses

// ---------------------------------------------------------------------------
// Submission type
// ---------------------------------------------------------------------------
export type Submission = {
  id: string;
  name: string;
  district: string;
  createdAt: string;
  status: 'pending' | 'approved' | 'rejected';
  role: 'producer' | 'transporter' | 'distributor';
  docs: { label: string; fileType: string }[];
  cid?: string;
  qrData?: string;
  approvedAt?: string;
  approvedBy?: string;
  nextStage?: string;
};

// ---------------------------------------------------------------------------
// TWO-LAYER PERSISTENCE:
//   Layer 1 — globalThis: survives hot-reloads (file saves during dev)
//   Layer 2 — JSON file:  survives full server restarts (npm run dev)
//
// On startup: load from file → hydrate globalThis.
// On every write: update globalThis + file atomically.
//
// In production: delete everything below and replace read()/write() with
// your ORM calls (e.g. prisma.submission.findMany()).
// ---------------------------------------------------------------------------
const DB_FILE = path.join(process.cwd(), '.submissions.json');

const g = globalThis as typeof globalThis & { __nischit_db__?: Submission[] };

function read(): Submission[] {
  // If already hydrated in memory, use it (fastest path)
  if (g.__nischit_db__) return g.__nischit_db__;

  // Otherwise load from disk
  try {
    if (fs.existsSync(DB_FILE)) {
      const raw = fs.readFileSync(DB_FILE, 'utf-8').trim();
      if (raw) {
        g.__nischit_db__ = JSON.parse(raw) as Submission[];
        console.log('[submissions] Loaded', g.__nischit_db__.length, 'records from disk');
        return g.__nischit_db__;
      }
    }
  } catch (e) {
    console.error('[submissions] Failed to read file, starting fresh:', e);
  }

  g.__nischit_db__ = [];
  return g.__nischit_db__;
}

function write(data: Submission[]): void {
  g.__nischit_db__ = data;
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2), 'utf-8');
  } catch (e) {
    console.error('[submissions] Failed to write file (data still in memory):', e);
  }
}

// ---------------------------------------------------------------------------
// GET /api/submissions
// ---------------------------------------------------------------------------
export async function GET() {
  try {
    const data = read();
    console.log('[submissions] GET —', data.length, 'records');
    return NextResponse.json(data);
  } catch (error) {
    console.error('API GET Error:', error);
    return NextResponse.json({ error: 'Failed to fetch data' }, { status: 500 });
  }
}

// ---------------------------------------------------------------------------
// POST /api/submissions
// ---------------------------------------------------------------------------
// export async function POST(request: Request) {
//   try {
//     const body = await request.json();

//     if (!body.name || !body.docs) {
//       return NextResponse.json({ error: 'Missing required fields: name, docs' }, { status: 400 });
//     }

//     const newSubmission: Submission = {
//       id: `APP-${Date.now()}`,
//       district: '',
//       ...body,
//       status: 'pending',   // always force pending — client cannot override
//       createdAt: new Date().toISOString(),
//       cid: `Qm${Math.random().toString(36).slice(2, 12).toUpperCase()}${Date.now()}`,
//     };

//     const db = read();
//     db.push(newSubmission);
//     write(db);

//     console.log('[submissions] POST — id:', newSubmission.id, '| role:', newSubmission.role, '| total:', db.length);
//     return NextResponse.json(newSubmission, { status: 201 });
//   } catch (error) {
//     console.error('API POST Error:', error);
//     return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
//   }
// }
// export async function POST(request: Request) {
//   try {

//     const form = await request.formData();

//     const name = form.get("name") as string;
//     const district = form.get("district") as string;
//     const role = form.get("role") as "producer" | "transporter" | "distributor";

//     const files = form.getAll("files") as File[];

//     if (!name || files.length === 0) {
//       return NextResponse.json(
//         { error: "Missing required fields" },
//         { status: 400 }
//       );
//     }

//     const docs: { label: string; fileType: string }[] = [];
//     const cids: string[] = [];

//     for (const file of files) {

//       const buffer = Buffer.from(await file.arrayBuffer());

//       const data = new FormData();
//       data.append("file", new Blob([buffer]), file.name);

//       const pinataRes = await fetch(
//         "https://api.pinata.cloud/pinning/pinFileToIPFS",
//         {
//           method: "POST",
//           headers: {
//             pinata_api_key: process.env.PINATA_API_KEY!,
//             pinata_secret_api_key: process.env.PINATA_SECRET_API_KEY!
//           },
//           body: data
//         }
//       );

//       const result = await pinataRes.json();

//       docs.push({
//         label: file.name,
//         fileType: file.type || "Unknown"
//       });

//       cids.push(result.IpfsHash);
//     }

//     const newSubmission: Submission = {
//       id: `APP-${Date.now()}`,
//       name,
//       district,
//       role,
//       docs,
//       status: "pending",
//       createdAt: new Date().toISOString(),
//       cid: cids[0] // first CID stored
//     };

//     const db = read();
//     db.push(newSubmission);
//     write(db);

//     console.log("[submissions] POST — id:", newSubmission.id);

//     return NextResponse.json(newSubmission, { status: 201 });

//   } catch (error) {

//     console.error("API POST Error:", error);

//     return NextResponse.json(
//       { error: "Internal Server Error" },
//       { status: 500 }
//     );
//   }
// }
export async function POST(request: Request) {
  try {

    const form = await request.formData();

    const node_role = form.get("role") as string;
    const node_id = form.get("name") as string;
    const files = form.getAll("files") as File[];

    if (!node_role || !node_id || files.length === 0) {
      return NextResponse.json(
        { error: "Missing required fields" },
        { status: 400 }
      );
    }

    const connection = await mysql.createConnection({
      host: "localhost",
      user: "root",
      password: "",
      database: "subsidy_system",
    });

    const docs: { label: string; fileType: string }[] = [];
    let firstCID = "";

    for (const file of files) {

      const buffer = Buffer.from(await file.arrayBuffer());

      const data = new FormData();
      data.append("file", new Blob([buffer]), file.name);

      const pinataRes = await fetch(
        "https://api.pinata.cloud/pinning/pinFileToIPFS",
        {
          method: "POST",
          headers: {
            pinata_api_key: process.env.PINATA_API_KEY!,
            pinata_secret_api_key: process.env.PINATA_SECRET_API_KEY!
          },
          body: data
        }
      );

      const result = await pinataRes.json();

      const cid = result.IpfsHash;

      if (!firstCID) firstCID = cid;

      docs.push({
        label: file.name,
        fileType: file.type || "Unknown"
      });

      // SAVE IN DATABASE
      await connection.execute(
        `INSERT INTO node_documents 
        (node_role, node_id, document_type, ipfs_hash, uploaded_at)
        VALUES (?, ?, ?, ?, NOW())`,
        [
          node_role,
          node_id,
          file.name,
          cid
        ]
      );
    }

    await connection.end();

    const newSubmission: Submission = {
      id: `APP-${Date.now()}`,
      name: node_id,
      district: "",
      role: node_role as any,
      docs,
      status: "pending",
      createdAt: new Date().toISOString(),
      cid: firstCID
    };

    const db = read();
    db.push(newSubmission);
    write(db);

    return NextResponse.json(newSubmission, { status: 201 });

  } catch (error) {

    console.error("Upload Error:", error);

    return NextResponse.json(
      { error: "Upload failed" },
      { status: 500 }
    );
  }
}

// ---------------------------------------------------------------------------
// PATCH /api/submissions — admin approve / reject
// ---------------------------------------------------------------------------
export async function PATCH(request: Request) {
  try {
    const body = await request.json();
    const { id, status, approvedBy } = body;

    if (!id || !status) {
      return NextResponse.json({ error: 'Missing id or status' }, { status: 400 });
    }

    const db = read();
    const index = db.findIndex((s) => s.id === id);
    if (index === -1) {
      return NextResponse.json({ error: 'Submission not found' }, { status: 404 });
    }

    const existing = db[index];

    const nextStage =
      status === 'approved'
        ? existing.role === 'producer'
          ? 'transporter_handover'
          : existing.role === 'transporter'
            ? 'distributor_handover'
            : 'beneficiary_delivery'
        : undefined;

    const qrData =
      status === 'approved'
        ? JSON.stringify({
          submissionId: existing.id,
          role: existing.role,
          cid: existing.cid,
          approvedBy: approvedBy ?? 'Admin',
          approvedAt: new Date().toISOString(),
          nextStage,
        })
        : undefined;

    db[index] = {
      ...existing,
      status,
      approvedBy: approvedBy ?? 'Admin',
      approvedAt: new Date().toISOString(),
      qrData,
      nextStage,
    };

    write(db);

    console.log('[submissions] PATCH — id:', id, '| status:', status, '| nextStage:', nextStage);
    return NextResponse.json(db[index]);
  } catch (error) {
    console.error('API PATCH Error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}