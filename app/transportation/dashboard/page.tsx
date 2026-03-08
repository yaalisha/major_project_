"use client";

// =============================================================================
// app/transporter/page.tsx
//
// SEQUENCE DIAGRAM FLOW:
//   1. Processor uploads docs  → POST /api/submissions (role:"producer")
//   2. Admin approves          → qrData set, nextStage:"transporter_handover"
//   3. THIS PAGE shows that QR → fetches role:"producer" + status:"approved"
//   4. Transporter taps "Scan to Accept" → opens camera → scans the QR
//      TODO (backend): decode QR → smartContract.completeStage(itemId, "Processor")
//   5. Transporter uploads own docs → POST /api/submissions (role:"transporter")
//   6. Admin approves those → qrData for Distributor generated on backend
//
// BACKEND TODOs:
//   A. fetchHandoverQRs: replace client-side filter with ?role=producer&status=approved
//   B. fetchMyDocs: replace with ?role=transporter&submittedBy=SESSION_USER_ID
//   C. handleCameraScan: decode QR image → smartContract.completeStage(itemId, "Processor")
//   D. QR display: replace <QRPlaceholderSVG> with <QRCodeSVG value={sub.qrData} size={100} />
// =============================================================================

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

type Submission = {
  id: string;
  name: string;
  district: string;
  createdAt: string;
  status: "pending" | "approved" | "rejected";
  role: "producer" | "transporter" | "distributor";
  docs: { label: string; fileType: string }[];
  cid?: string;
  qrData?: string;
  approvedAt?: string;
  approvedBy?: string;
};

type ActiveView = "overview" | "submit";

// type FileEntry = { label: string; fileType: string };
type FileEntry = { label: string; fileType: string; file: File };

type SubmissionStatus = "pending" | "approved" | "rejected";

function StatusBadge({ status }: { status: Submission["status"] }) {
  const map: Record<
    Submission["status"],
    { bg: string; color: string; label: string }
  > = {
    pending: { bg: "#fff8e1", color: "#f59e0b", label: "Pending Admin" },
    approved: { bg: "#e8f5e9", color: "#16a34a", label: "Approved" },
    rejected: { bg: "#fce4ec", color: "#dc2626", label: "Rejected" },
  };
  const s = map[status];
  return (
    <span
      style={{
        background: s.bg,
        color: s.color,
        borderRadius: 20,
        padding: "3px 10px",
        fontSize: 11,
        fontWeight: 700,
      }}
    >
      {s.label}
    </span>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      <span style={{ fontSize: 12, color: "#3D4B9C", fontWeight: 500 }}>
        {label}
      </span>
      <span style={{ fontSize: 14, fontWeight: 400 }}>{value}</span>
    </div>
  );
}

// QR placeholder SVG — backend replaces with <QRCodeSVG value={sub.qrData} size={100} />
function QRPlaceholderSVG() {
  return (
    <svg width="80" height="80" viewBox="0 0 80 80" fill="none">
      <rect width="80" height="80" rx="6" fill="#f0f0f0" />
      <rect x="6" y="6" width="24" height="24" rx="3" fill="#3D4B9C" />
      <rect x="11" y="11" width="14" height="14" rx="1" fill="#fff" />
      <rect x="14" y="14" width="8" height="8" fill="#3D4B9C" />
      <rect x="50" y="6" width="24" height="24" rx="3" fill="#3D4B9C" />
      <rect x="55" y="11" width="14" height="14" rx="1" fill="#fff" />
      <rect x="58" y="14" width="8" height="8" fill="#3D4B9C" />
      <rect x="6" y="50" width="24" height="24" rx="3" fill="#3D4B9C" />
      <rect x="11" y="55" width="14" height="14" rx="1" fill="#fff" />
      <rect x="14" y="58" width="8" height="8" fill="#3D4B9C" />
      {[38, 42, 46, 50, 54, 58, 62, 66, 70].map((x, i) =>
        [38, 42, 46, 50, 54, 58, 62, 66, 70]
          .filter((_, j) => (i * 3 + j) % 2 === 0)
          .map((y, j) => (
            <rect
              key={`${i}-${j}`}
              x={x}
              y={y}
              width="3"
              height="3"
              fill="#3D4B9C"
              opacity={0.4 + (i % 3) * 0.2}
            />
          )),
      )}
    </svg>
  );
}

// All document types the transporter can upload in one go
const DOC_OPTIONS: { label: string; description: string }[] = [
  { label: "Toll Receipt", description: "Upload toll booth payment receipt" },
  { label: "Fuel Receipt", description: "Upload fuel station receipt" },
  { label: "GPS Log", description: "Upload GPS tracking log file" },
  {
    label: "Delivery Challan",
    description: "Upload signed delivery challan from distributor",
  },
];

export default function TransporterDashboardPage() {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  const [toast, setToast] = useState<{
    show: boolean;
    message: string;
    type: "success" | "error";
  }>({ show: false, message: "", type: "success" });
  const [activeView, setActiveView] = useState<ActiveView>("overview");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const timer = useRef<number | null>(null);

  // ── Submit Documents form state ───────────────────────────────────────────
  const [transporterName, setTransporterName] = useState("");
  const [district, setDistrict] = useState("");
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [pendingLabel, setPendingLabel] = useState("");
  const [loadingStatus, setLoadingStatus] = useState(false);

  // ── Two separate data buckets ─────────────────────────────────────────────
  const [handoverQRs, setHandoverQRs] = useState<Submission[]>([]);
  const [myDocs, setMyDocs] = useState<Submission[]>([]);

  useEffect(() => {
    if (!toast.show) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = window.setTimeout(
      () => setToast((t) => ({ ...t, show: false })),
      3000,
    );
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [toast.show, toast.message]);

  function showToast(msg: string, type: "success" | "error" = "success") {
    setToast({ show: true, message: msg, type });
  }

  // Fetch A: approved producer submissions — QR for transporter
  const fetchHandoverQRs = useCallback(async () => {
    try {
      const res = await fetch("/api/submissions");
      if (!res.ok) throw new Error();
      const data: Submission[] = await res.json();
      setHandoverQRs(
        data.filter((s) => s.role === "producer" && s.status === "approved"),
      );
    } catch {
      showToast("Failed to load handover QR.", "error");
    }
  }, []);

  // Fetch B: transporter's own uploaded docs
  const fetchMyDocs = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const res = await fetch("/api/submissions");
      if (!res.ok) throw new Error();
      const data: Submission[] = await res.json();
      setMyDocs(
        data
          .filter((s) => s.role === "transporter")
          .sort(
            (a, b) =>
              new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
          ),
      );
    } catch {
      showToast("Failed to load submissions.", "error");
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    fetchHandoverQRs();
    fetchMyDocs();
    const interval = setInterval(() => {
      fetchHandoverQRs();
      fetchMyDocs();
    }, 10_000);
    return () => clearInterval(interval);
  }, [fetchHandoverQRs, fetchMyDocs]);

  // When navigating to submit view, refresh statuses
  useEffect(() => {
    if (activeView === "submit") fetchMyDocs();
  }, [activeView, fetchMyDocs]);

  // ── File attach (per-button, stores label + fileType) ─────────────────────
  const triggerUpload = (label: string) => {
    setPendingLabel(label);
    fileInputRef.current?.click();
  };

  // const handleFileAttach = (e: React.ChangeEvent<HTMLInputElement>) => {
  //   if (e.target.files) {
  //     const newEntries = Array.from(e.target.files).map(
  //       (f) =>
  //         ({
  //           label: pendingLabel,
  //           fileType: f.type || "Unknown Type",
  //           // store the filename for display — label stays as doc type
  //           _filename: f.name,
  //         }) as FileEntry & { _filename?: string },
  //     );
  //     setFiles((prev) => [...prev, ...newEntries]);
  //   }
  //   e.target.value = "";
  // };
  const handleFileAttach = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      const newEntries = Array.from(e.target.files).map((f) => ({
        label: pendingLabel,
        fileType: f.type || "Unknown Type",
        file: f
      }));

      setFiles((prev) => [...prev, ...newEntries]);
    }

    e.target.value = "";
  };

  const removeFile = (index: number) =>
    setFiles((prev) => prev.filter((_, i) => i !== index));

  // ── Submit all attached files as one submission ───────────────────────────
  // const handleSubmit = async () => {

  //   if (files.length === 0 || !transporterName || !district) {
  //     showToast("Please fill all fields and attach documents.", "error");
  //     return;
  //   }

  //   setIsSubmitting(true);

  //   try {

  //     // Upload each document to IPFS
  //     for (const doc of files) {

  //       const formData = new FormData();
  //       formData.append("file", doc.file);
  //       formData.append("node_role", "transporter");
  //       formData.append("node_id", transporterName);
  //       formData.append("document_type", doc.label);

  //       const res = await fetch("/api/ipfs-upload", {
  //         method: "POST",
  //         body: formData
  //       });

  //       const data = await res.json();

  //       if (!data.success) {
  //         throw new Error("IPFS upload failed");
  //       }
  //     }

  //     // Then create submission entry
  //     const payload = {
  //       name: transporterName,
  //       district,
  //       role: "transporter",
  //       docs: files.map(({ label, fileType }) => ({ label, fileType }))
  //     };

  //     const res = await fetch("/api/submissions", {
  //       method: "POST",
  //       headers: { "Content-Type": "application/json" },
  //       body: JSON.stringify(payload)
  //     });

  //     if (!res.ok) throw new Error();

  //     showToast("Documents uploaded and submitted.");

  //     setFiles([]);
  //     setTransporterName("");
  //     setDistrict("");

  //     fetchMyDocs();

  //   } catch (err) {
  //     showToast("Upload failed.", "error");
  //   }

  //   setIsSubmitting(false);
  // };
  const handleSubmit = async () => {

    if (files.length === 0 || !transporterName || !district) {
      showToast("Please fill all fields and attach documents.", "error");
      return;
    }

    setIsSubmitting(true);

    try {

      // Upload documents to IPFS
      for (const doc of files) {

        const formData = new FormData();
        formData.append("file", doc.file);
        formData.append("node_role", "transporter");
        formData.append("node_id", transporterName);
        formData.append("document_type", doc.label);

        const res = await fetch("/api/ipfs-upload", {
          method: "POST",
          body: formData
        });

        const data = await res.json();

        if (!res.ok || !data.success) {
          throw new Error("IPFS upload failed");
        }
      }

      // Create submission entry (optional)
      try {

        const payload = {
          name: transporterName,
          district,
          role: "transporter",
          docs: files.map(({ label, fileType }) => ({ label, fileType })),
        };

        const res = await fetch("/api/submissions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify(payload)
        });

        if (!res.ok) {
          console.warn("Submission API failed but uploads succeeded");
        }

      } catch (err) {
        console.warn("Submission request failed but IPFS upload worked");
      }

      showToast("Documents uploaded successfully!");

      setFiles([]);
      setTransporterName("");
      setDistrict("");

      fetchMyDocs();

    } catch (err) {

      console.error(err);
      showToast("Upload failed. Please try again.", "error");

    }

    setIsSubmitting(false);
  };

  // ── Camera scan ───────────────────────────────────────────────────────────
  const handleCameraScan = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) {
      // TODO (backend): decode QR from `file`, then call smartContract.completeStage(submissionId, "Processor")
      showToast("QR captured — backend will wire the contract call here.");
    }
  };

  return (
    <div style={styles.shell}>
      {/* Hidden file inputs */}
      <input
        type="file"
        ref={fileInputRef}
        style={{ display: "none" }}
        onChange={handleFileAttach}
        accept="image/*,.pdf,.txt,.csv"
      />
      <input
        type="file"
        ref={cameraInputRef}
        style={{ display: "none" }}
        onChange={handleCameraScan}
        accept="image/*"
        capture="environment"
      />

      {toast.show && (
        <div
          style={{
            ...styles.toast,
            background: toast.type === "error" ? "#dc2626" : "#1e8e3e",
          }}
        >
          {toast.type === "success" ? "✓" : "✗"} {toast.message}
        </div>
      )}

      {/* ── Sidebar ── */}
      <aside style={styles.sidebar}>
        <div style={{ marginBottom: "24px" }}>
          <div style={styles.logo}>निश्चित</div>
          <div style={styles.logoSub}>Transporter Portal</div>
        </div>

        <nav style={styles.nav}>
          <button
            style={{
              ...styles.navItem,
              ...(activeView === "overview" && styles.active),
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
            onClick={() => setActiveView("overview")}
          >
            Route Overview
            {handoverQRs.length > 0 && (
              <span style={styles.qrDot}>{handoverQRs.length}</span>
            )}
          </button>

          <button
            style={{
              ...styles.navItem,
              ...(activeView === "submit" && styles.active),
            }}
            onClick={() => setActiveView("submit")}
          >
            Submit Documents
          </button>
        </nav>

        <div style={{ marginTop: "auto" }}>
          <button onClick={() => router.push("/")} style={styles.logout}>
            Logout
          </button>
        </div>
      </aside>

      {/* ── Main ── */}
      <main style={styles.main}>
        <header style={styles.header}>
          <h1 style={styles.h1}>
            {activeView === "overview" ? "Route Overview" : "Submit Documents"}
          </h1>
          <p style={styles.sub}>
            {activeView === "overview"
              ? "Log trip expenses and verify stock delivery to municipalities"
              : "Fill in your details, attach trip documents, and submit for Admin verification"}
          </p>
        </header>

        {/* ══════════════════════════════════════════════════════ OVERVIEW ══ */}
        {activeView === "overview" && (
          <>
            <section style={styles.card}>
              <h2 style={styles.h2}>Active Trip Status</h2>
              <div style={styles.grid}>
                <Info label="Current Route" value="Warehouse A → Municipal B" />
                <Info label="Vehicle" value="Truck #8829" />
                <Info label="Vehicle Number" value="BA 2 PA 4567" />
              </div>
            </section>

            {/* Handover QR from Producer */}
            <section style={{ ...styles.card, marginTop: 16 }}>
              <h2 style={styles.h2}>Handover QR from Producer</h2>
              {handoverQRs.length === 0 ? (
                <div style={styles.waitingBox}>
                  <div style={{ fontSize: 28, marginBottom: 8 }}>⏳</div>
                  <div
                    style={{
                      fontSize: 14,
                      fontWeight: 600,
                      color: "#555",
                      marginBottom: 4,
                    }}
                  >
                    Awaiting Admin Approval
                  </div>
                  <div style={{ fontSize: 13, color: "#888" }}>
                    The Producer has submitted documents. Once the Admin
                    approves them, the handover QR will appear here for you to
                    scan.
                  </div>
                </div>
              ) : (
                <>
                  <p
                    style={{
                      fontSize: 13,
                      color: "#555",
                      marginBottom: 16,
                      marginTop: 0,
                    }}
                  >
                    The Producer's documents have been verified by Admin. Scan
                    the QR below to confirm receipt of goods and start the
                    Transportation Stage on the blockchain.
                  </p>
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 12,
                    }}
                  >
                    {handoverQRs.map((sub) => (
                      <div key={sub.id} style={styles.approvedRow}>
                        <div style={{ flex: 1 }}>
                          <div
                            style={{
                              fontWeight: 600,
                              fontSize: 14,
                              marginBottom: 2,
                            }}
                          >
                            {sub.name}
                          </div>
                          <div style={{ fontSize: 11, color: "#888" }}>
                            {sub.docs.map((d) => d.label).join(", ")}
                          </div>
                          {sub.cid && (
                            <div
                              style={{
                                fontSize: 10,
                                color: "#3D4B9C",
                                fontFamily: "monospace",
                                marginTop: 4,
                              }}
                            >
                              CID: {sub.cid}
                            </div>
                          )}
                          <div
                            style={{
                              fontSize: 11,
                              color: "#16a34a",
                              fontWeight: 600,
                              marginTop: 4,
                            }}
                          >
                            ✓ Approved by {sub.approvedBy}
                            {sub.approvedAt &&
                              ` · ${new Date(sub.approvedAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`}
                          </div>
                          <button
                            style={{ ...styles.scanBtn, marginTop: 12 }}
                            onClick={() => cameraInputRef.current?.click()}
                          >
                            <svg
                              width="15"
                              height="15"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              style={{ marginRight: 6 }}
                            >
                              <path d="M4 14V6a2 2 0 0 1 2-2h8" />
                              <path d="M20 14V6a2 2 0 0 0-2-2h-8" />
                              <path d="M4 18v2a2 2 0 0 0 2 2h8" />
                              <path d="M20 18v2a2 2 0 0 1-2 2h-8" />
                              <line
                                x1="4"
                                y1="12"
                                x2="20"
                                y2="12"
                                strokeDasharray="4 3"
                              />
                            </svg>
                            Scan to Accept Handover
                          </button>
                        </div>
                        <div style={styles.qrPlaceholder}>
                          <QRPlaceholderSVG />
                          <div
                            style={{
                              fontSize: 10,
                              color: "#3D4B9C",
                              fontWeight: 600,
                              marginTop: 6,
                              textAlign: "center",
                            }}
                          >
                            QR Placeholder
                          </div>
                          <div
                            style={{
                              fontSize: 9,
                              color: "#aaa",
                              marginTop: 2,
                              textAlign: "center",
                            }}
                          >
                            Backend pending
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </section>
          </>
        )}

        {/* ═══════════════════════════════════════════════ SUBMIT DOCUMENTS ══ */}
        {activeView === "submit" && (
          <section style={styles.card}>
            <h2 style={styles.h2}>Upload Documents</h2>
            <p style={styles.text}>
              Fill in your transporter details and attach trip receipts — toll,
              fuel, GPS log, and delivery challan — for Admin verification.
            </p>

            {/* ID + District inputs */}
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 12,
                marginBottom: 20,
              }}
            >
              <input
                type="text"
                placeholder="Transporter ID"
                value={transporterName}
                onChange={(e) => setTransporterName(e.target.value)}
                style={styles.input}
              />
              <input
                type="text"
                placeholder="District"
                value={district}
                onChange={(e) => setDistrict(e.target.value)}
                style={styles.input}
              />
            </div>

            {/* One upload button per document type */}
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 10,
                alignItems: "flex-start",
              }}
            >
              {DOC_OPTIONS.map((opt) => (
                <button
                  key={opt.label}
                  style={{
                    ...styles.uploadBtn,
                    opacity: isSubmitting ? 0.5 : 1,
                  }}
                  disabled={isSubmitting}
                  onClick={() => triggerUpload(opt.label)}
                >
                  <div>
                    <div style={{ fontWeight: 600 }}>Attach {opt.label}</div>
                    <div style={{ fontSize: 11, opacity: 0.8, marginTop: 2 }}>
                      {opt.description}
                    </div>
                  </div>
                  <svg
                    style={{ marginLeft: 16, flexShrink: 0 }}
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                    <polyline points="17 8 12 3 7 8" />
                    <line x1="12" y1="3" x2="12" y2="15" />
                  </svg>
                </button>
              ))}
            </div>

            {/* Attached files list */}
            {files.length > 0 && (
              <div style={styles.fileList}>
                <div
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    color: "#aaa",
                    marginBottom: 8,
                    textTransform: "uppercase",
                    letterSpacing: 0.5,
                  }}
                >
                  Attached Files ({files.length})
                </div>
                {files.map((f, i) => (
                  <div
                    key={i}
                    style={{
                      ...styles.fileItem,
                      borderBottom:
                        i < files.length - 1
                          ? "1px solid rgba(0,0,0,0.05)"
                          : "none",
                    }}
                  >
                    <div
                      style={{ display: "flex", alignItems: "center", gap: 8 }}
                    >
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="#3D4B9C"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                        <polyline points="14 2 14 8 20 8" />
                      </svg>
                      <div>
                        <div
                          style={{
                            fontSize: 13,
                            fontWeight: 500,
                            color: "#333",
                          }}
                        >
                          {f.label}
                        </div>
                        <div style={{ fontSize: 11, color: "#aaa" }}>
                          {f.fileType}
                        </div>
                      </div>
                    </div>
                    <button
                      style={styles.removeBtn}
                      onClick={() => removeFile(i)}
                      title="Remove"
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Submit / Cancel */}
            <div style={{ display: "flex", gap: 10, marginTop: 20 }}>
              <button
                style={{ ...styles.primary, opacity: isSubmitting ? 0.7 : 1 }}
                onClick={handleSubmit}
                disabled={isSubmitting}
              >
                {isSubmitting ? "Submitting..." : "Submit"}
              </button>
              <button
                style={styles.secondary}
                onClick={() => {
                  setFiles([]);
                  setTransporterName("");
                  setDistrict("");
                  setActiveView("overview");
                }}
              >
                Cancel
              </button>
            </div>

            {/* ── Submission Status ── */}
            <div
              style={{
                marginTop: 32,
                borderTop: "1px solid rgba(0,0,0,0.08)",
                paddingTop: 24,
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginBottom: 16,
                }}
              >
                <h2 style={{ ...styles.h2, marginBottom: 0 }}>
                  Submission Status
                </h2>
                <button
                  style={styles.refreshBtn}
                  onClick={fetchMyDocs}
                  disabled={loadingStatus}
                >
                  {loadingStatus ? "Loading…" : "↻ Refresh"}
                </button>
              </div>

              {loadingStatus ? (
                <div
                  style={{
                    padding: "24px 0",
                    textAlign: "center",
                    color: "#aaa",
                    fontSize: 14,
                  }}
                >
                  Loading submissions…
                </div>
              ) : myDocs.length === 0 ? (
                <div
                  style={{
                    padding: "24px 0",
                    textAlign: "center",
                    color: "#aaa",
                    fontSize: 13,
                  }}
                >
                  No submissions yet. Fill in the form above and hit Submit.
                </div>
              ) : (
                <div
                  style={{ display: "flex", flexDirection: "column", gap: 12 }}
                >
                  {myDocs.map((s) => (
                    <SubmissionStatusCard key={s.id} submission={s} />
                  ))}
                </div>
              )}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}

// ── Submission Status Card (mirrors processor dashboard) ──────────────────────
function SubmissionStatusCard({ submission }: { submission: Submission }) {
  const cfg: Record<
    SubmissionStatus,
    {
      bg: string;
      border: string;
      color: string;
      icon: string;
      label: string;
      message: string;
    }
  > = {
    pending: {
      bg: "#fffbeb",
      border: "#fbbf24",
      color: "#92400e",
      icon: "⏳",
      label: "Pending Review",
      message:
        "Your documents have been submitted and are awaiting Admin approval.",
    },
    approved: {
      bg: "#f0fdf4",
      border: "#86efac",
      color: "#065f46",
      icon: "✓",
      label: "Approved",
      message: "Your submission has been verified and approved by the Admin.",
    },
    rejected: {
      bg: "#fef2f2",
      border: "#fca5a5",
      color: "#991b1b",
      icon: "✕",
      label: "Rejected",
      message:
        "Your submission was not approved. Please resubmit with correct documents.",
    },
  };
  const c = cfg[submission.status];
  return (
    <div
      style={{
        border: `1px solid ${c.border}`,
        borderRadius: 10,
        background: c.bg,
        overflow: "hidden",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          padding: "12px 16px",
          borderBottom: `1px solid ${c.border}`,
        }}
      >
        <span style={{ fontSize: 18, lineHeight: 1 }}>{c.icon}</span>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: c.color }}>
            {c.label}
          </div>
          <div
            style={{
              fontSize: 12,
              color: c.color,
              opacity: 0.85,
              marginTop: 1,
            }}
          >
            {c.message}
          </div>
        </div>
        <span
          style={{
            fontSize: 10,
            fontWeight: 600,
            color: c.color,
            background: "rgba(255,255,255,0.6)",
            padding: "3px 8px",
            borderRadius: 12,
            border: `1px solid ${c.border}`,
          }}
        >
          {submission.status.toUpperCase()}
        </span>
      </div>
      <div
        style={{
          padding: "12px 16px",
          display: "flex",
          flexWrap: "wrap",
          gap: 20,
        }}
      >
        <DetailItem label="Submission ID" value={submission.id} mono />
        <DetailItem label="Name" value={submission.name} />
        <DetailItem label="District" value={submission.district} />
        <DetailItem
          label="Submitted"
          value={new Date(submission.createdAt).toLocaleString("en-US", {
            month: "short",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          })}
        />
        {submission.approvedBy && (
          <DetailItem label="Reviewed By" value={submission.approvedBy} />
        )}
        {submission.approvedAt && (
          <DetailItem
            label="Reviewed At"
            value={new Date(submission.approvedAt).toLocaleString("en-US", {
              month: "short",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
            })}
          />
        )}
      </div>
      <div style={{ padding: "0 16px 14px" }}>
        <div
          style={{
            fontSize: 11,
            fontWeight: 600,
            color: "#888",
            textTransform: "uppercase",
            marginBottom: 6,
          }}
        >
          Documents ({submission.docs.length})
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {submission.docs.map((doc, i) => (
            <span key={i} style={styles.docPill}>
              <svg
                width="11"
                height="11"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                style={{ flexShrink: 0 }}
              >
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
              </svg>
              {doc.label}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

function DetailItem({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      <span
        style={{
          fontSize: 10,
          fontWeight: 600,
          color: "#888",
          textTransform: "uppercase",
        }}
      >
        {label}
      </span>
      <span
        style={{
          fontSize: 12,
          color: "#333",
          fontFamily: mono ? "monospace" : "inherit",
          fontWeight: 500,
        }}
      >
        {value}
      </span>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  shell: {
    display: "flex",
    minHeight: "100vh",
    background: "#F0EAD6",
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif",
    color: "#1b1b1b",
  },
  sidebar: {
    width: 260,
    background: "#ffffff",
    borderRight: "1px solid rgba(0,0,0,0.1)",
    padding: "18px",
    display: "flex",
    flexDirection: "column",
  },
  logo: { fontSize: 20, fontWeight: 700, color: "#3D4B9C" },
  logoSub: { fontSize: 12, color: "#555", marginBottom: 16 },
  nav: { display: "flex", flexDirection: "column", gap: 10 },
  navItem: {
    textAlign: "left",
    padding: "10px 12px",
    borderRadius: 8,
    border: "1px solid rgba(0,0,0,0.12)",
    background: "#fff",
    fontWeight: 500,
    cursor: "pointer",
  },
  active: {
    background: "rgba(61,75,156,0.08)",
    color: "#3D4B9C",
    border: "1px solid #3D4B9C",
  },
  qrDot: {
    background: "#3D4B9C",
    color: "#fff",
    borderRadius: 20,
    padding: "1px 7px",
    fontSize: 10,
    fontWeight: 700,
  },
  logout: {
    marginTop: 20,
    padding: "10px",
    borderRadius: 8,
    border: "1px solid rgba(0,0,0,0.12)",
    background: "#fff",
    cursor: "pointer",
    fontWeight: 500,
    color: "#9a1b1b",
    width: "100%",
  },
  main: { flex: 1, padding: 28 },
  header: { marginBottom: 18 },
  h1: { margin: 0, fontSize: 24, fontWeight: 600 },
  sub: { fontSize: 13, color: "#555" },
  card: {
    background: "#fff",
    borderRadius: 12,
    padding: 20,
    border: "1px solid rgba(0,0,0,0.12)",
  },
  h2: {
    marginBottom: 14,
    marginTop: 0,
    fontSize: 18,
    fontWeight: 600,
    color: "#3D4B9C",
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "1fr 1fr 1fr",
    gap: 12,
    marginBottom: 14,
  },
  text: { fontSize: 13, color: "#666", marginBottom: 20, lineHeight: "1.5" },
  input: {
    padding: "12px",
    borderRadius: "8px",
    border: "1px solid #ddd",
    fontSize: "14px",
  },
  waitingBox: {
    border: "2px dashed rgba(0,0,0,0.1)",
    borderRadius: 10,
    padding: "32px 24px",
    textAlign: "center",
    background: "#fafafa",
  },
  approvedRow: {
    display: "flex",
    alignItems: "flex-start",
    gap: 20,
    padding: "14px 16px",
    borderRadius: 8,
    border: "1px solid #bbf7d0",
    background: "#f0fdf4",
  },
  qrPlaceholder: {
    border: "2px dashed rgba(61,75,156,0.25)",
    borderRadius: 8,
    background: "#f8faff",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    padding: "12px 16px",
    flexShrink: 0,
  },
  scanBtn: {
    display: "inline-flex",
    alignItems: "center",
    background: "#3D4B9C",
    color: "#fff",
    padding: "8px 16px",
    borderRadius: 7,
    border: "none",
    cursor: "pointer",
    fontSize: 13,
    fontWeight: 500,
  },
  uploadBtn: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "space-between",
    background: "#3D4B9C",
    color: "#fff",
    padding: "10px 18px",
    borderRadius: 8,
    border: "none",
    cursor: "pointer",
    textAlign: "left",
    minWidth: 280,
  },
  fileList: {
    marginTop: 16,
    padding: "12px 14px",
    border: "1px solid rgba(0,0,0,0.08)",
    borderRadius: 8,
    background: "#fafafa",
  },
  fileItem: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    padding: "8px 0",
  },
  removeBtn: {
    background: "none",
    border: "none",
    cursor: "pointer",
    color: "#aaa",
    fontSize: 13,
    padding: "2px 6px",
    borderRadius: 4,
    lineHeight: 1,
  },
  primary: {
    background: "#3D4B9C",
    color: "#fff",
    padding: "12px 24px",
    borderRadius: 8,
    border: "none",
    fontWeight: 600,
    cursor: "pointer",
    fontSize: "14px",
  },
  secondary: {
    background: "transparent",
    color: "#777",
    padding: "12px 24px",
    borderRadius: 8,
    border: "1px solid #ddd",
    fontWeight: 500,
    cursor: "pointer",
    fontSize: "14px",
  },
  refreshBtn: {
    padding: "7px 14px",
    borderRadius: 8,
    border: "1px solid rgba(0,0,0,0.1)",
    background: "#fff",
    color: "#444",
    fontSize: 13,
    cursor: "pointer",
    fontWeight: 500,
  },
  docPill: {
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    fontSize: 11,
    color: "#3D4B9C",
    background: "#ede9fe",
    padding: "3px 10px",
    borderRadius: 20,
    fontWeight: 500,
  },
  recentRow: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    padding: "10px 12px",
    borderRadius: 6,
    border: "1px solid rgba(0,0,0,0.08)",
    marginBottom: 6,
    background: "#fff",
  },
  toast: {
    position: "fixed",
    top: 20,
    right: 20,
    color: "#fff",
    padding: "10px 14px",
    borderRadius: 8,
    fontSize: 13,
    fontWeight: 500,
    zIndex: 1000,
  },
};
