import React, { useState, useEffect } from "react";
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Box,
  Typography,
  TextField,
  Button,
  RadioGroup,
  FormControlLabel,
  Radio,
  Chip,
  Alert,
  CircularProgress,
  Tabs,
  Tab,
  IconButton,
  Tooltip,
  Collapse,
} from "@mui/material";
import {
  Email as EmailIcon,
  Send as SendIcon,
  ContentCopy as ContentCopyIcon,
  OpenInNew as OpenInNewIcon,
  Close as CloseIcon,
  Preview as PreviewIcon,
  Edit as EditIcon,
  Settings as SettingsIcon,
  CheckCircle as CheckCircleIcon,
} from "@mui/icons-material";
import axios from "axios";

const DS_TESTER_API = "/ds-tester";
const DEFAULT_FROM_EMAIL = "business@trailytics.com";

export default function AssignAnomalyEmailModal({
  open,
  onClose,
  client,
  anomalies = [],
  selectedAnomaly = null,
  onAssigned,
}) {
  const [activeTab, setActiveTab] = useState(0); // 0 = Form, 1 = Live Preview
  const [recipients, setRecipients] = useState(() => {
    try {
      const u = JSON.parse(sessionStorage.getItem("user") || "{}");
      if (u.email) return u.email;
    } catch (e) {}
    return "shushant@trailytics.com";
  });
  const [fromEmail, setFromEmail] = useState(DEFAULT_FROM_EMAIL);
  const [priority, setPriority] = useState("P1 - Critical");
  const [notes, setNotes] = useState("");
  const [showAdvancedSmtp, setShowAdvancedSmtp] = useState(false);
  const [customPassword, setCustomPassword] = useState("");
  const [customSmtpHost, setCustomSmtpHost] = useState("");

  const [sending, setSending] = useState(false);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewHtml, setPreviewHtml] = useState("");
  const [previewError, setPreviewError] = useState(null);
  const [previewMeta, setPreviewMeta] = useState({ clientLabel: "", modules: [], subject: "", count: 0 });
  const [sendResult, setSendResult] = useState(null);
  const [copied, setCopied] = useState(false);

  // Compute anomaly list to forward
  const targetAnomalies = selectedAnomaly ? [selectedAnomaly] : anomalies;
  const resolvedClientParam = client || "all";

  // Load preview immediately when modal opens, debounced slightly while typing
  useEffect(() => {
    if (open) {
      setSendResult(null);
      setCopied(false);
      if (!previewHtml) {
        fetchEmailPreview();
        return;
      }
      const timer = setTimeout(() => {
        fetchEmailPreview();
      }, 250);
      return () => clearTimeout(timer);
    } else {
      setPreviewHtml("");
    }
  }, [open, resolvedClientParam, anomalies, selectedAnomaly, priority, notes, fromEmail, recipients]);

  const fetchEmailPreview = async () => {
    setLoadingPreview(true);
    setPreviewError(null);
    try {
      const emailList = recipients
        ? recipients.split(/[,;]+/).map((s) => s.trim()).filter((e) => e.length > 0)
        : [];
      const res = await axios.post(`${DS_TESTER_API}/anomaly/preview-email`, {
        client: resolvedClientParam,
        recipients: emailList.length > 0 ? emailList : ["Unassigned"],
        anomaly_ids: targetAnomalies.map((a) => a.id).filter(Boolean),
        notes,
        priority,
        from_email: fromEmail || DEFAULT_FROM_EMAIL,
        mark_assigned: false,
      });
      if (res.data?.html) {
        setPreviewHtml(res.data.html);
        setPreviewMeta({
          clientLabel: res.data.client_label || resolvedClientParam,
          modules: res.data.modules || [],
          subject: res.data.subject || "",
          count: res.data.count ?? targetAnomalies.length,
        });
      }
    } catch (e) {
      console.error("Preview fetch error:", e);
      setPreviewError(e.response?.data?.detail || e.message || "Failed to load email preview.");
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleSendEmail = async () => {
    const emailList = recipients
      .split(/[,;]+/)
      .map((e) => e.trim())
      .filter((e) => e.length > 0 && e.includes("@"));

    if (emailList.length === 0) {
      setSendResult({
        success: false,
        message: "Please enter at least one valid recipient email address.",
      });
      return;
    }

    setSending(true);
    setSendResult(null);

    try {
      const payload = {
        client: resolvedClientParam,
        recipients: emailList,
        anomaly_ids: targetAnomalies.map((a) => a.id).filter(Boolean),
        notes,
        priority,
        from_email: fromEmail.trim() || DEFAULT_FROM_EMAIL,
        from_password: customPassword.trim() || null,
        smtp_host: customSmtpHost.trim() || null,
      };

      const res = await axios.post(`${DS_TESTER_API}/anomaly/assign-email`, payload);
      const data = res.data;

      if (data.success) {
        if (typeof onAssigned === "function") {
          onAssigned();
        }
        setSendResult({
          success: true,
          mode: "smtp",
          message: `Dispatched all ${data.anomalies_count} anomaly issue(s) to ${emailList.join(", ")} via Outlook SMTP!`,
          mailtoUrl: data.mailto_url,
        });
      } else {
        await handleCopyRichHtml(data.html_preview || previewHtml);
        setSendResult({
          success: false,
          mode: "fallback",
          message: (data.error || "SMTP authentication error.") + " The complete report has been copied to your clipboard — click 'Open in Outlook 365 (Web)' below and press Ctrl + V.",
          htmlPreview: data.html_preview,
        });
      }
    } catch (err) {
      await handleCopyRichHtml(previewHtml);
      setSendResult({
        success: false,
        mode: "fallback",
        message: (err.response?.data?.detail || err.message || "Failed to dispatch email.") + " Complete HTML report copied to clipboard — click 'Open in Outlook 365 (Web)' below.",
      });
    } finally {
      setSending(false);
    }
  };

  const handleCopyRichHtml = async (htmlOverride = null) => {
    const rawHtml = typeof htmlOverride === "string" && htmlOverride.trim() ? htmlOverride : previewHtml;
    if (!rawHtml || typeof rawHtml !== "string") return false;

    try {
      // 1. Modern Clipboard API with text/html MIME type (renders visual cards & tables in Outlook)
      if (navigator.clipboard && window.ClipboardItem) {
        const tempDiv = document.createElement("div");
        tempDiv.innerHTML = rawHtml;
        const plainText = tempDiv.innerText || tempDiv.textContent || "Trailytics Commercial Anomaly Report";

        const blobHtml = new Blob([rawHtml], { type: "text/html" });
        const blobText = new Blob([plainText], { type: "text/plain" });

        const item = new ClipboardItem({
          "text/html": blobHtml,
          "text/plain": blobText,
        });

        await navigator.clipboard.write([item]);
        setCopied(true);
        setTimeout(() => setCopied(false), 3500);
        return true;
      }
    } catch (e) {
      console.warn("Async clipboard rich copy fallback:", e);
    }

    // 2. Fallback: Select offscreen DOM node and execCommand('copy') for rich formatting
    try {
      const container = document.createElement("div");
      container.innerHTML = rawHtml;
      container.setAttribute("contenteditable", "true");
      container.style.position = "fixed";
      container.style.top = "0";
      container.style.left = "-9999px";
      container.style.backgroundColor = "#ffffff";
      document.body.appendChild(container);

      const range = document.createRange();
      range.selectNodeContents(container);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);

      const ok = document.execCommand("copy");
      selection.removeAllRanges();
      document.body.removeChild(container);

      if (ok) {
        setCopied(true);
        setTimeout(() => setCopied(false), 3500);
        return true;
      }
    } catch (err) {
      console.warn("execCommand rich copy failed:", err);
    }

    // 3. Fallback: formatted plain text summary (never raw object)
    try {
      const tempDiv = document.createElement("div");
      tempDiv.innerHTML = rawHtml;
      await navigator.clipboard.writeText(tempDiv.innerText || tempDiv.textContent || rawHtml);
      setCopied(true);
      setTimeout(() => setCopied(false), 3000);
      return true;
    } catch (err2) {
      return false;
    }
  };

  const getMailFields = (subjectOverride = "") => {
    const clientLabel = previewMeta.clientLabel || (resolvedClientParam === "all" ? "ALL BRANDS" : resolvedClientParam.toUpperCase());
    const cleanRecipients = (recipients || "")
      .split(/[,;]+/)
      .map((r) => r.trim())
      .filter(Boolean)
      .join(";");

    const issuesCount = previewMeta.count || targetAnomalies.length;
    const modTag = previewMeta.modules?.length === 1
      ? previewMeta.modules[0]
      : (previewMeta.modules?.length > 1 ? `${previewMeta.modules.length} Modules` : "All Modules");
    const subjectText = subjectOverride || previewMeta.subject || `[${priority}] [${modTag}] Commercial Anomaly Assigned: ${clientLabel} (${issuesCount} Issues)`;
    const subject = encodeURIComponent(subjectText);

    // Deep link directly to Outlook 365 Web compose.
    // The full visual HTML report (with all detected anomalies) is placed on the clipboard for Ctrl + V paste.
    const webOutlookUrl = `https://outlook.office.com/mail/deeplink/compose?to=${encodeURIComponent(cleanRecipients)}&subject=${subject}`;

    return { clientLabel, cleanRecipients, subjectText, subject, webOutlookUrl };
  };

  const handleSendViaOutlookWeb = async () => {
    const emailList = (recipients || "")
      .split(/[,;]+/)
      .map((e) => e.trim())
      .filter((e) => e.includes("@"));

    // Copy currently rendered full HTML immediately while user click gesture is active
    let copiedOk = false;
    if (previewHtml) {
      copiedOk = await handleCopyRichHtml(previewHtml);
    }

    let freshHtml = previewHtml;
    let freshSubject = previewMeta.subject;
    let freshCount = targetAnomalies.length;

    // 1. Persist assignment in anomaly store and fetch fresh HTML containing ALL target anomalies
    try {
      const res = await axios.post(`${DS_TESTER_API}/anomaly/preview-email`, {
        client: resolvedClientParam,
        recipients: emailList.length > 0 ? emailList : (recipients ? [recipients] : [DEFAULT_FROM_EMAIL]),
        anomaly_ids: targetAnomalies.map((a) => a.id).filter(Boolean),
        notes: notes || "Assigned via Outlook Web",
        priority,
        from_email: fromEmail || DEFAULT_FROM_EMAIL,
        mark_assigned: true,
      });
      if (res.data?.html) {
        freshHtml = res.data.html;
        freshSubject = res.data.subject || freshSubject;
        freshCount = res.data.count ?? freshCount;
        setPreviewHtml(res.data.html);
        setPreviewMeta({
          clientLabel: res.data.client_label || resolvedClientParam,
          modules: res.data.modules || [],
          subject: freshSubject,
          count: freshCount,
        });
      }
      if (typeof onAssigned === "function") {
        onAssigned();
      }
    } catch (e) {
      console.warn("Assignment persist error:", e);
    }

    // 2. Refresh clipboard with latest HTML (if focus was kept; if browser rejected post-await write, keep initial copy)
    if (freshHtml && (!copiedOk || freshHtml !== previewHtml)) {
      await handleCopyRichHtml(freshHtml);
    }

    // 3. Open Outlook Web compose window
    const { webOutlookUrl, cleanRecipients } = getMailFields(freshSubject);
    window.open(webOutlookUrl, "_blank");

    // 4. Display user guidance banner
    setSendResult({
      success: true,
      mode: "web",
      message: `Assigned & Saved! All ${freshCount} anomaly issue(s) assigned to ${cleanRecipients || DEFAULT_FROM_EMAIL}. The full visual HTML report is copied to your clipboard — in Outlook, click in the email body and press Ctrl + V to paste all ${freshCount} anomalies together.`,
    });
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="md"
      fullWidth
      PaperProps={{
        sx: {
          borderRadius: "18px",
          p: 1,
          maxHeight: "92vh",
          display: "flex",
          flexDirection: "column",
        },
      }}
    >
      <DialogTitle sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", pb: 1 }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
          <Box
            sx={{
              width: 36,
              height: 36,
              borderRadius: "10px",
              bgcolor: "#eff6ff",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "#2563eb",
            }}
          >
            <EmailIcon fontSize="small" />
          </Box>
          <Box>
            <Typography sx={{ fontWeight: 800, fontSize: "16px", color: "#0f172a" }}>
              Assign Commercial Anomalies via Outlook
            </Typography>
            <Typography variant="caption" sx={{ color: "#64748b", fontWeight: 600 }}>
              Forward detailed HTML report with 5-level drill-down tables to tester/engineer
            </Typography>
          </Box>
        </Box>
        <IconButton size="small" onClick={onClose} sx={{ color: "#94a3b8" }}>
          <CloseIcon fontSize="small" />
        </IconButton>
      </DialogTitle>

      <Box sx={{ px: 3, borderBottom: "1px solid #e2e8f0" }}>
        <Tabs value={activeTab} onChange={(e, v) => setActiveTab(v)}>
          <Tab
            icon={<EditIcon fontSize="small" />}
            iconPosition="start"
            label="Configure Assignment"
            sx={{ textTransform: "none", fontWeight: 700, fontSize: "13px" }}
          />
          <Tab
            icon={<PreviewIcon fontSize="small" />}
            iconPosition="start"
            label="Live Outlook HTML Preview"
            sx={{ textTransform: "none", fontWeight: 700, fontSize: "13px" }}
          />
        </Tabs>
      </Box>

      <DialogContent sx={{ p: 3, overflowY: "auto", flex: 1 }}>
        {activeTab === 0 ? (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 2.5 }}>
            {/* Target Client, Module(s) & Anomalies Count Badge */}
            <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, flexWrap: "wrap", p: 1.5, bgcolor: "#f8fafc", borderRadius: "10px", border: "1px solid #e2e8f0" }}>
              <Typography sx={{ fontSize: "12px", fontWeight: 700, color: "#475569" }}>
                Target Brand:
              </Typography>
              <Chip
                label={previewMeta.clientLabel || (resolvedClientParam === "all" ? "ALL BRANDS" : resolvedClientParam.toUpperCase())}
                size="small"
                sx={{ fontWeight: 800, fontSize: "12px", bgcolor: "#2563eb", color: "#ffffff" }}
              />
              {previewMeta.modules?.length > 0 && (
                <>
                  <Typography sx={{ fontSize: "12px", fontWeight: 700, color: "#475569", ml: 0.5 }}>
                    Module(s):
                  </Typography>
                  <Chip
                    label={previewMeta.modules.join(", ")}
                    size="small"
                    sx={{ fontWeight: 700, fontSize: "12px", bgcolor: "#eff6ff", color: "#1d4ed8", border: "1px solid #bfdbfe" }}
                  />
                </>
              )}
              <Typography sx={{ fontSize: "12px", fontWeight: 700, color: "#475569", ml: 0.5 }}>
                Scope:
              </Typography>
              <Chip
                label={`${previewMeta.count || targetAnomalies.length} Anomaly Issue(s) Included`}
                size="small"
                sx={{ fontWeight: 700, fontSize: "12px", bgcolor: "#fee2e2", color: "#dc2626", border: "1px solid #fecaca" }}
              />
            </Box>

            {/* Recipient Input Field */}
            <Box>
              <Typography sx={{ fontSize: "12px", fontWeight: 700, color: "#1e293b", mb: 0.8 }}>
                Tester / Assignee Email Address(es) <span style={{ color: "#dc2626" }}>*</span>
              </Typography>
              <TextField
                fullWidth
                size="small"
                placeholder="e.g. qa-tester@trailytics.com, supply-chain-lead@trailytics.com"
                value={recipients}
                onChange={(e) => setRecipients(e.target.value)}
                helperText="Separate multiple tester emails with commas."
                sx={{
                  "& .MuiOutlinedInput-root": {
                    borderRadius: "10px",
                    fontSize: "13px",
                  },
                }}
              />
            </Box>

            {/* Sender (From) Email Field - Defaults to business@trailytics.com with custom override */}
            <Box>
              <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 0.8 }}>
                <Typography sx={{ fontSize: "12px", fontWeight: 700, color: "#1e293b" }}>
                  Sender (From) Email
                </Typography>
                <Button
                  size="small"
                  onClick={() => setShowAdvancedSmtp(!showAdvancedSmtp)}
                  startIcon={<SettingsIcon fontSize="small" />}
                  sx={{ textTransform: "none", fontSize: "11px", fontWeight: 700, p: 0, minWidth: "auto", color: "#64748b" }}
                >
                  {showAdvancedSmtp ? "Hide Custom SMTP" : "Custom SMTP Password"}
                </Button>
              </Box>
              <TextField
                fullWidth
                size="small"
                value={fromEmail}
                onChange={(e) => setFromEmail(e.target.value)}
                placeholder="business@trailytics.com"
                helperText="Default is business@trailytics.com. Override if you wish to dispatch from your own address."
                sx={{
                  "& .MuiOutlinedInput-root": {
                    borderRadius: "10px",
                    fontSize: "13px",
                  },
                }}
              />

              {/* Optional Custom Password / SMTP Settings */}
              <Collapse in={showAdvancedSmtp}>
                <Box sx={{ mt: 1.5, p: 2, bgcolor: "#f8fafc", borderRadius: "10px", border: "1px dashed #cbd5e1", display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1.5 }}>
                  <TextField
                    size="small"
                    type="password"
                    label="Custom SMTP / App Password"
                    value={customPassword}
                    onChange={(e) => setCustomPassword(e.target.value)}
                    placeholder="Enter password or leave blank for .env default"
                    sx={{ "& .MuiOutlinedInput-root": { borderRadius: "8px", fontSize: "12px" } }}
                  />
                  <TextField
                    size="small"
                    label="SMTP Host (Default: smtp.office365.com)"
                    value={customSmtpHost}
                    onChange={(e) => setCustomSmtpHost(e.target.value)}
                    placeholder="smtp.office365.com"
                    sx={{ "& .MuiOutlinedInput-root": { borderRadius: "8px", fontSize: "12px" } }}
                  />
                </Box>
              </Collapse>
            </Box>

            {/* Priority Selection */}
            <Box>
              <Typography sx={{ fontSize: "12px", fontWeight: 700, color: "#1e293b", mb: 0.8 }}>
                Assignment Priority
              </Typography>
              <RadioGroup
                row
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
                sx={{ gap: 2 }}
              >
                <FormControlLabel
                  value="P1 - Critical"
                  control={<Radio size="small" sx={{ color: "#dc2626", "&.Mui-checked": { color: "#dc2626" } }} />}
                  label={<Typography sx={{ fontSize: "13px", fontWeight: 700, color: "#dc2626" }}>P1 - Critical (Immediate Action)</Typography>}
                />
                <FormControlLabel
                  value="P2 - High Urgency"
                  control={<Radio size="small" sx={{ color: "#ea580c", "&.Mui-checked": { color: "#ea580c" } }} />}
                  label={<Typography sx={{ fontSize: "13px", fontWeight: 600, color: "#ea580c" }}>P2 - High Urgency</Typography>}
                />
                <FormControlLabel
                  value="P3 - Standard"
                  control={<Radio size="small" sx={{ color: "#2563eb", "&.Mui-checked": { color: "#2563eb" } }} />}
                  label={<Typography sx={{ fontSize: "13px", fontWeight: 600, color: "#2563eb" }}>P3 - Standard Review</Typography>}
                />
              </RadioGroup>
            </Box>

            {/* Custom Assigner Notes / Instructions */}
            <Box>
              <Typography sx={{ fontSize: "12px", fontWeight: 700, color: "#1e293b", mb: 0.8 }}>
                Instructions / Diagnostic Notes for Tester (Optional)
              </Typography>
              <TextField
                fullWidth
                multiline
                rows={3}
                placeholder="e.g. Please verify stockouts in Bhuj hub for Prestige Magic Plus stove. Run Step 1 and Step 2 consistency once vendor PO updates."
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                sx={{
                  "& .MuiOutlinedInput-root": {
                    borderRadius: "10px",
                    fontSize: "13px",
                  },
                }}
              />
            </Box>

            {/* Send Result Banner */}
            {sendResult && (
              <Alert
                severity={sendResult.success ? "success" : "warning"}
                icon={sendResult.success ? <CheckCircleIcon /> : undefined}
                sx={{ borderRadius: "10px", fontSize: "13px", fontWeight: 600 }}
              >
                {sendResult.message}
                {sendResult.mode === "fallback" && (
                  <Box sx={{ mt: 1.5, display: "flex", gap: 1, flexWrap: "wrap" }}>
                    <Button
                      size="small"
                      variant="contained"
                      onClick={handleSendViaOutlookWeb}
                      startIcon={<OpenInNewIcon />}
                      sx={{ bgcolor: "#0078d4", "&:hover": { bgcolor: "#005a9e" }, textTransform: "none", fontSize: "11px", fontWeight: 700 }}
                    >
                      Open in Outlook 365 (Web)
                    </Button>
                    <Button
                      size="small"
                      variant="outlined"
                      onClick={() => handleCopyRichHtml()}
                      startIcon={<ContentCopyIcon />}
                      sx={{ textTransform: "none", fontSize: "11px", fontWeight: 700, borderColor: "#cbd5e1", color: "#334155" }}
                    >
                      {copied ? "Copied Formatted Report!" : "Copy Formatted Email"}
                    </Button>
                  </Box>
                )}</Alert>
            )}
          </Box>
        ) : (
          /* Tab 1: Live Outlook HTML Preview */
          <Box sx={{ height: 480, display: "flex", flexDirection: "column" }}>
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 1.5 }}>
              <Typography sx={{ fontSize: "12px", color: "#64748b", fontWeight: 600 }}>
                This is the exact pixel-perfect HTML layout rendered in Microsoft Outlook:
              </Typography>
              <Button
                size="small"
                variant="outlined"
                onClick={() => handleCopyRichHtml()}
                startIcon={<ContentCopyIcon />}
                sx={{ textTransform: "none", fontSize: "11px", fontWeight: 700 }}
              >
                {copied ? "Copied Formatted Report!" : "Copy Formatted Email"}
              </Button>
            </Box>
            {loadingPreview ? (
              <Box sx={{ display: "flex", alignItems: "center", justifyContent: "center", flex: 1 }}>
                <CircularProgress size={24} sx={{ color: "#2563eb" }} />
              </Box>
            ) : previewError ? (
              <Alert severity="error" sx={{ borderRadius: "10px" }}>
                {previewError}
              </Alert>
            ) : (
              <Box
                component="iframe"
                srcDoc={previewHtml}
                title="Outlook Email Live Preview"
                sx={{
                  width: "100%",
                  height: "100%",
                  border: "1px solid #cbd5e1",
                  borderRadius: "10px",
                  bgcolor: "#ffffff",
                }}
              />
            )}
          </Box>
        )}
      </DialogContent>

      <DialogActions sx={{ px: 3, pb: 2, pt: 1, display: "flex", justifyContent: "space-between" }}>
        <Box sx={{ display: "flex", gap: 1, alignItems: "center" }}>
          <Button
            size="small"
            variant="outlined"
            onClick={() => handleCopyRichHtml()}
            startIcon={<ContentCopyIcon />}
            sx={{
              borderRadius: "8px",
              fontSize: "12px",
              fontWeight: 700,
              textTransform: "none",
              color: "#334155",
              borderColor: "#cbd5e1",
            }}
          >
            {copied ? "Copied Formatted Report!" : "Copy Formatted Email"}
          </Button>
        </Box>

        <Box sx={{ display: "flex", gap: 1, alignItems: "center" }}>
          <Button
            size="small"
            onClick={onClose}
            sx={{ color: "#64748b", textTransform: "none", fontWeight: 600, fontSize: "12px" }}
          >
            Cancel
          </Button>
          <Button
            size="small"
            variant="outlined"
            disabled={sending || targetAnomalies.length === 0}
            onClick={handleSendEmail}
            startIcon={sending ? <CircularProgress size={14} /> : <SendIcon />}
            sx={{
              borderRadius: "8px",
              textTransform: "none",
              fontWeight: 700,
              fontSize: "12px",
              borderColor: "#16a34a",
              color: "#15803d",
              bgcolor: "#f0fdf4",
              px: 2,
              "&:hover": { bgcolor: "#dcfce7", borderColor: "#15803d" },
            }}
          >
            {sending ? "Sending All..." : `Send All (${targetAnomalies.length}) via SMTP`}
          </Button>
          <Button
            size="small"
            variant="contained"
            disabled={targetAnomalies.length === 0}
            onClick={handleSendViaOutlookWeb}
            startIcon={<OpenInNewIcon />}
            sx={{
              bgcolor: "#0078d4",
              "&:hover": { bgcolor: "#005a9e" },
              borderRadius: "8px",
              textTransform: "none",
              fontWeight: 700,
              fontSize: "13px",
              px: 3,
              py: 0.8,
              boxShadow: "0 2px 6px rgba(0, 120, 212, 0.35)",
            }}
          >
            Send via Outlook Web
          </Button>
        </Box>
      </DialogActions>
    </Dialog>
  );
}
