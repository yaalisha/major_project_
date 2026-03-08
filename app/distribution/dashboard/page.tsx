"use client";

// =============================================================================
// app/distributor/page.tsx
//
// SEQUENCE DIAGRAM FLOW:
//   1. Transporter uploads docs → POST /api/submissions (role:"transporter")
//   2. Admin approves           → qrData set, nextStage:"distributor_handover"
//   3. THIS PAGE shows that QR → fetches role:"transporter" + status:"approved"
//   4. Distributor taps "Scan to Accept" → opens camera → scans the QR
//      TODO (backend): decode QR → smartContract.completeStage(itemId, "Transporter")
//   5. Distributor uploads own docs → POST /api/submissions (role:"distributor")
//   6. Admin approves those → qrData for Beneficiary generated on backend
//   7. THIS PAGE shows the Beneficiary QR → fetches role:"distributor" + status:"approved"
//
// BACKEND TODOs:
//   A. fetchHandoverQRs: replace filter with ?role=transporter&status=approved
//   B. fetchMyDocs: replace with ?role=distributor&submittedBy=SESSION_USER_ID
//   C. handleCameraScan: decode QR → smartContract.completeStage(itemId, "Transporter")
//   D. QR display: replace placeholder with <QRCodeSVG value={sub.qrData} size={80} />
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
  nextStage?: string;
};

type ActiveView = "overview" | "submit";

type FileEntry = {
  label: string;
  fileType: string;
  file: File;
};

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

// QR placeholder — backend replaces with <QRCodeSVG value={sub.qrData} size={80} />
function QRPlaceholderBox() {
  return (
    <div style={styles.qrPlaceholder}>
      <svg width="48" height="48" viewBox="0 0 48 48" fill="none">
        <rect
          x="2"
          y="2"
          width="18"
          height="18"
          rx="2"
          stroke="#3D4B9C"
          strokeWidth="2"
          fill="none"
        />
        <rect x="6" y="6" width="10" height="10" rx="1" fill="#3D4B9C" />
        <rect
          x="28"
          y="2"
          width="18"
          height="18"
          rx="2"
          stroke="#3D4B9C"
          strokeWidth="2"
          fill="none"
        />
        <rect x="32" y="6" width="10" height="10" rx="1" fill="#3D4B9C" />
        <rect
          x="2"
          y="28"
          width="18"
          height="18"
          rx="2"
          stroke="#3D4B9C"
          strokeWidth="2"
          fill="none"
        />
        <rect x="6" y="32" width="10" height="10" rx="1" fill="#3D4B9C" />
        <rect x="28" y="28" width="4" height="4" fill="#3D4B9C" />
        <rect x="34" y="28" width="4" height="4" fill="#3D4B9C" />
        <rect x="40" y="28" width="6" height="4" fill="#3D4B9C" />
        <rect x="28" y="34" width="6" height="4" fill="#3D4B9C" />
        <rect x="36" y="34" width="4" height="4" fill="#3D4B9C" />
        <rect x="40" y="38" width="6" height="8" fill="#3D4B9C" />
        <rect x="28" y="40" width="10" height="6" fill="#3D4B9C" />
      </svg>
      <div
        style={{
          fontSize: 10,
          color: "#3D4B9C",
          fontWeight: 600,
          marginTop: 6,
        }}
      >
        QR Placeholder
      </div>
      <div style={{ fontSize: 10, color: "#aaa", marginTop: 2 }}>
        Backend pending
      </div>
    </div>
  );
}

// All document types the distributor can upload in one go
const DOC_OPTIONS: { label: string; description: string }[] = [
  {
    label: "Beneficiary Receipt",
    description: "Signed receipt from beneficiary",
  },
  { label: "Handover Photo", description: "Photo proof of item handover" },
  {
    label: "Stock Register Entry",
    description: "Official stock distribution register",
  },
];

export default function DistributorDashboardPage() {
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
  const [distributorName, setDistributorName] = useState("");
  const [district, setDistrict] = useState("");
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [pendingLabel, setPendingLabel] = useState("");
  const [loadingStatus, setLoadingStatus] = useState(false);

  // ── Two separate data buckets ─────────────────────────────────────────────
  // handoverQRs: approved TRANSPORTER submissions → QR for this distributor to scan
  // myDocs:      Documents THIS distributor uploaded (role="distributor")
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

  // Fetch A: approved transporter submissions — QR for this distributor
  // TODO (backend): fetch("/api/submissions?role=transporter&status=approved")
  const fetchHandoverQRs = useCallback(async () => {
    try {
      const res = await fetch("/api/submissions");
      if (!res.ok) throw new Error();
      const data: Submission[] = await res.json();
      setHandoverQRs(
        data.filter((s) => s.role === "transporter" && s.status === "approved"),
      );
    } catch {
      showToast("Failed to load handover QR.", "error");
    }
  }, []);

  // Fetch B: distributor's own docs
  // TODO (backend): fetch("/api/submissions?role=distributor&submittedBy=SESSION_USER_ID")
  const fetchMyDocs = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const res = await fetch("/api/submissions");
      if (!res.ok) throw new Error();
      const data: Submission[] = await res.json();
      setMyDocs(
        data
          .filter((s) => s.role === "distributor" && s.name === distributorName)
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

  useEffect(() => {
    if (activeView === "submit") fetchMyDocs();
  }, [activeView, fetchMyDocs]);

  // ── File attach ───────────────────────────────────────────────────────────
  const triggerUpload = (label: string) => {
    setPendingLabel(label);
    fileInputRef.current?.click();
  };

  // const handleFileAttach = (e: React.ChangeEvent<HTMLInputElement>) => {
  //   if (e.target.files) {
  //     const newEntries = Array.from(e.target.files).map((f) => ({
  //       label: pendingLabel,
  //       fileType: f.type || "Unknown Type",
  //     }));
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
  //   if (files.length === 0 || !distributorName || !district) {
  //     showToast(
  //       "Please fill all fields and attach at least one document.",
  //       "error",
  //     );
  //     return;
  //   }
  //   setIsSubmitting(true);
  //   const payload = {
  //     name: distributorName,
  //     district,
  //     role: "distributor",
  //     docs: files.map(({ label, fileType }) => ({ label, fileType })),
  //   };
  //   try {
  //     const res = await fetch("/api/submissions", {
  //       method: "POST",
  //       headers: { "Content-Type": "application/json" },
  //       body: JSON.stringify(payload),
  //     });
  //     if (!res.ok) throw new Error();
  //     showToast("Documents submitted. Waiting for Admin approval.");
  //     setFiles([]);
  //     setDistributorName("");
  //     setDistrict("");
  //     fetchMyDocs();
  //   } catch {
  //     showToast("Submission failed. Please try again.", "error");
  //   } finally {
  //     setIsSubmitting(false);
  //   }
  // };
  const handleSubmit = async () => {

    if (files.length === 0 || !distributorName || !district) {
      showToast("Please fill all fields and attach documents.", "error");
      return;
    }

    setIsSubmitting(true);

    try {

      const uploadedDocs = [];

      for (const f of files) {

        const formData = new FormData();
        formData.append("file", f.file);
        formData.append("node_role", "distributor");
        formData.append("node_id", distributorName);
        formData.append("document_type", f.label);

        const res = await fetch("/api/ipfs-upload", {
          method: "POST",
          body: formData
        });

        if (!res.ok) {
          throw new Error("IPFS upload failed");
        }

        const data = await res.json();

        uploadedDocs.push({
          label: f.label,
          fileType: f.fileType
        });
      }

      // create submission record
      const payload = {
        name: distributorName,
        district: district,
        role: "distributor",
        docs: uploadedDocs
      };

      const res = await fetch("/api/submissions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify(payload)
      });

      if (!res.ok) throw new Error();

      showToast("Documents uploaded and submitted.");

      setFiles([]);
      setDistributorName("");
      setDistrict("");

      fetchMyDocs();

    } catch (err) {
      showToast("Upload failed.", "error");
    }

    setIsSubmitting(false);
  };

  // ── Camera scan ───────────────────────────────────────────────────────────
  const handleCameraScan = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) {
      // TODO (backend): decode QR from `file`, then call smartContract.completeStage(submissionId, "Transporter")
      showToast("QR image captured. Backend will process the scan.");
    }
  };

  // Distributor's own approved docs — carry the QR for the Beneficiary
  const myApprovedDocs = myDocs.filter(
    (s) => s.role === "distributor" && s.status === "approved",
  );

  return (
    <div style={styles.shell}>
      {/* Hidden file inputs */}
      <input
        type="file"
        ref={fileInputRef}
        style={{ display: "none" }}
        onChange={handleFileAttach}
        accept="image/*,.pdf"
      />
      {/* capture="environment" opens rear camera on mobile */}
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
          <div style={styles.logoSub}>Subsidy Distribution</div>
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
            Dashboard Home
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
            {activeView === "overview"
              ? "Distribution Overview"
              : "Submit Documents"}
          </h1>
          <p style={styles.sub}>
            {activeView === "overview"
              ? "Manage subsidy stock and upload applicant verification for Admin approval."
              : "Fill in your details, attach distribution documents, and submit for Admin verification."}
          </p>
        </header>

        {/* ══════════════════════════════════════════════════════ OVERVIEW ══ */}
        {activeView === "overview" && (
          <>
            <section style={styles.card}>
              <h2 style={styles.h2}>Current Batch Status</h2>
              <div style={styles.grid}>
                <Info
                  label="Municipality"
                  value="Ward No. 4 - Central Office"
                />
                <Info label="Subsidy Item" value="Electric Irrigation Pumps" />
                <Info label="Total Stock" value="120 Units" />
                <Info label="Distributed" value="48 Units (40%)" />
                <Info label="Admin Verified" value="42/48 Submissions" />
                <Info label="Pending Verification" value="6 Required" />
              </div>
            </section>

            {/* ── Handover QR from Transporter ── */}
            <section style={{ ...styles.card, marginTop: 16 }}>
              <h2 style={styles.h2}>Handover QR from Transporter</h2>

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
                    The Transporter has submitted documents. Once the Admin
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
                    The Transporter's documents have been verified by Admin.
                    Scan the QR below to confirm receipt of stock and start the
                    Distribution Stage on the blockchain.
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
                        {/* TODO (backend): replace with <QRCodeSVG value={sub.qrData} size={80} /> */}
                        <QRPlaceholderBox />
                      </div>
                    ))}
                  </div>
                </>
              )}
            </section>

            {/* ── Beneficiary QR — only after distributor's own docs are approved ── */}
            {myApprovedDocs.length > 0 && (
              <section style={{ ...styles.card, marginTop: 16 }}>
                <h2 style={styles.h2}>Beneficiary Handover QR</h2>
                <p
                  style={{
                    fontSize: 13,
                    color: "#555",
                    marginBottom: 16,
                    marginTop: 0,
                  }}
                >
                  Your stock register entry has been verified. Show this QR to
                  the <strong>Beneficiary</strong> to complete the final
                  delivery on the blockchain.
                </p>
                <div
                  style={{ display: "flex", flexDirection: "column", gap: 12 }}
                >
                  {myApprovedDocs.map((sub) => (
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
                        <div
                          style={{
                            fontSize: 11,
                            color: "#16a34a",
                            fontWeight: 600,
                            marginTop: 4,
                          }}
                        >
                          ✓ Approved
                        </div>
                      </div>
                      {/* TODO (backend): replace with <QRCodeSVG value={sub.qrData} size={80} /> */}
                      <QRPlaceholderBox />
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        )}

        {/* ═══════════════════════════════════════════════ SUBMIT DOCUMENTS ══ */}
        {activeView === "submit" && (
          <section style={styles.card}>
            <h2 style={styles.h2}>Upload Documents</h2>
            <p style={styles.text}>
              Fill in your distributor details and attach verification documents
              — beneficiary receipts, handover photos, and stock register
              entries — for Admin approval.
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
                placeholder="Distributor ID"
                value={distributorName}
                onChange={(e) => setDistributorName(e.target.value)}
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
                  setDistributorName("");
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

// ── Submission Status Card ────────────────────────────────────────────────────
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
    gridTemplateColumns: "1fr 1fr",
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
    border: "2px dashed rgba(61,75,156,0.3)",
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
