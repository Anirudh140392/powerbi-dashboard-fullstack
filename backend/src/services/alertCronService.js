// src/services/alertCronService.js
// Background task to send email alerts every 1 minute
import nodemailer from 'nodemailer';
import { queryAdminDB } from '../config/adminClickhouse.js';
import { decrypt } from '../utils/encryption.js';

import { generateDynamicAlertEmailHtml } from '../utils/dynamicAlertEmailTemplate.js';
import { fetchAllPlatformCategoryKPIs, getCWDateRange } from './categoryPerfSummaryDataService.js';
import { generateCategoryPerfSummaryEmailHtml } from '../utils/categoryPerfSummaryEmailTemplate.js';
import { buildAlertTemplateComponents, buildAlertFullText } from '../utils/whatsappTemplate.js';
import { sendWhatsappMessage } from './whatsappService.js';
import { getCompanyLogo, getLatestDataDate, computeDateRanges, getBrandOsaByPlatform, getImpactedSkus, getAggregateOsa, getSellingPriceCompData } from './alertDataService.js';
import { fetchPTDPlatformKPIs } from './ptdPerfSummaryDataService.js';
import { generatePtdPerfSummaryEmailHtml } from '../utils/ptdPerfSummaryEmailTemplate.js';

let cronIntervalId = null;

/**
 * Initialize nodemailer transport with Outlook credentials from .env
 */
const getTransporter = () => {
    const fromEmail = process.env.SMTP_USER || process.env.Alert_email || process.env.ALERT_EMAIL || 'no-reply@trailytics.com';
    const password = process.env.SMTP_PASS || process.env.Alert_email_password || process.env.ALERT_EMAIL_PASSWORD;
    const host = process.env.SMTP_HOST || 'smtp.office365.com';
    const port = parseInt(process.env.SMTP_PORT || '587', 10);

    if (!fromEmail || !password) {
        console.warn('[AlertCron] SMTP credentials are not set in .env');
        return null;
    }

    return nodemailer.createTransport({
        host: host,
        port: port,
        secure: port === 465,
        auth: {
            user: fromEmail,
            pass: password,
        },
        tls: {
            ciphers: 'SSLv3',
            rejectUnauthorized: false,
        }
    });
};

/**
 * Send alert/report emails to recipients using BCC so recipients cannot see each other.
 *
 * All recipient email addresses are added to the 'bcc' field.
 * The 'to' header is set to the sender address (fromName <fromEmail>).
 */
const sendAlertEmailToRecipients = async (transporter, { fromEmail, fromName, recipientEmailsStr, subject, text, html }) => {
    if (!recipientEmailsStr || typeof recipientEmailsStr !== 'string') return false;

    const recipients = recipientEmailsStr
        .split(/[,;]+/)
        .map(e => e.trim())
        .filter(e => e && e.includes('@'));

    if (recipients.length === 0) return false;

    const uniqueId = `${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;
    const mailOptions = {
        from: `"${fromName}" <${fromEmail}>`,
        to: `"${fromName}" <${fromEmail}>`,
        bcc: recipients,
        subject: subject,
        text: text || '',
        html: html,
        headers: {
            'Thread-Topic': `Alert-${uniqueId}`,
            'Thread-Index': Buffer.from(uniqueId).toString('base64'),
        },
    };

    try {
        const info = await transporter.sendMail(mailOptions);
        console.log(`[AlertCron] 📧 Report/Alert email delivered via BCC to ${recipients.length} recipient(s) (${recipients.join(', ')}). Message ID: ${info.messageId}`);
        return true;
    } catch (sendErr) {
        console.error(`[AlertCron] Failed to send BCC email to recipients (${recipients.join(', ')}):`, sendErr.message);

        // Fallback: send individually with BCC if bulk BCC fails
        let successCount = 0;
        for (const recipient of recipients) {
            const singleMailOptions = {
                from: `"${fromName}" <${fromEmail}>`,
                to: `"${fromName}" <${fromEmail}>`,
                bcc: recipient,
                subject: subject,
                text: text || '',
                html: html,
                headers: {
                    'Thread-Topic': `Alert-${uniqueId}`,
                    'Thread-Index': Buffer.from(uniqueId).toString('base64'),
                },
            };
            try {
                const info = await transporter.sendMail(singleMailOptions);
                console.log(`[AlertCron] 📧 Fallback BCC email delivered to ${recipient}. Message ID: ${info.messageId}`);
                successCount++;
            } catch (err) {
                console.error(`[AlertCron] Fallback BCC send failed for ${recipient}:`, err.message);
            }
        }
        return successCount > 0;
    }
};


/**
 * Helper to evaluate conditional operators dynamically (e.g. less than, greater than, equal to)
 */
const evalCondition = (val, op, thresh) => {
    if (!op) return val < thresh;
    const lowerOp = String(op).toLowerCase();
    if (lowerOp.includes('greater') || lowerOp.includes('gt') || lowerOp.includes('>')) {
        return val > thresh;
    }
    if (lowerOp.includes('equal') || lowerOp.includes('eq') || lowerOp.includes('=')) {
        return Math.abs(val - thresh) < 0.01;
    }
    return val < thresh;
};

/**
 * Format string operators into mathematical symbols (e.g. "gt" -> ">", "lt" -> "<")
 */
const formatOperatorSymbol = (op) => {
    if (!op) return '<';
    const lowerOp = String(op).toLowerCase();
    if (lowerOp.includes('gte') || lowerOp.includes('>=')) return '>=';
    if (lowerOp.includes('greater') || lowerOp.includes('gt') || lowerOp.includes('>')) return '>';
    if (lowerOp.includes('lte') || lowerOp.includes('<=')) return '<=';
    if (lowerOp.includes('equal') || lowerOp.includes('eq') || lowerOp.includes('=')) return '=';
    return '<';
};

/**
 * Extract user-selected platform name for display (e.g. "Blinkit", "Amazon")
 */
const getPlatformLabel = (platforms) => {
    if (Array.isArray(platforms) && platforms.length > 0) {
        const filtered = platforms.filter(p => p && p !== 'All Platforms');
        if (filtered.length > 0) {
            return filtered.join(', ');
        }
    }
    return '';
};

/**
 * Build SQL filter clause for rb_pdp_olap (Platform, Brand)
 */
const buildPdpFilterClause = (platforms, brands) => {
    const conds = [];
    if (Array.isArray(platforms) && platforms.length > 0) {
        const filteredPlats = platforms.filter(p => p && p !== 'All Platforms');
        if (filteredPlats.length > 0) {
            conds.push(`lower(Platform) IN (${filteredPlats.map(p => `'${p.trim().toLowerCase()}'`).join(',')})`);
        }
    }
    if (Array.isArray(brands) && brands.length > 0) {
        const filteredBrands = brands.filter(b => b && b !== 'All Brands');
        if (filteredBrands.length > 0) {
            conds.push(`lower(Brand) IN (${filteredBrands.map(b => `'${b.trim().toLowerCase()}'`).join(',')})`);
        }
    }
    return conds.length > 0 ? ' AND ' + conds.join(' AND ') : '';
};

/**
 * Build SQL filter clause for rb_kw_olap
 */
const buildKwFilterClause = (platforms, brands) => {
    const conds = [];
    if (Array.isArray(platforms) && platforms.length > 0) {
        const filteredPlats = platforms.filter(p => p && p !== 'All Platforms');
        if (filteredPlats.length > 0) {
            conds.push(`lower(platform_name) IN (${filteredPlats.map(p => `'${p.trim().toLowerCase()}'`).join(',')})`);
        }
    }
    if (Array.isArray(brands) && brands.length > 0) {
        const filteredBrands = brands.filter(b => b && b !== 'All Brands');
        if (filteredBrands.length > 0) {
            conds.push(`lower(brand) IN (${filteredBrands.map(b => `'${b.trim().toLowerCase()}'`).join(',')})`);
        }
    }
    return conds.length > 0 ? ' AND ' + conds.join(' AND ') : '';
};

/**
 * Build SQL filter clause for rb_pm_olap (Platform, brand)
 */
const buildPmFilterClause = (platforms, brands) => {
    const conds = [];
    if (Array.isArray(platforms) && platforms.length > 0) {
        const filteredPlats = platforms.filter(p => p && p !== 'All Platforms');
        if (filteredPlats.length > 0) {
            conds.push(`lower(Platform) IN (${filteredPlats.map(p => `'${p.trim().toLowerCase()}'`).join(',')})`);
        }
    }
    if (Array.isArray(brands) && brands.length > 0) {
        const filteredBrands = brands.filter(b => b && b !== 'All Brands');
        if (filteredBrands.length > 0) {
            conds.push(`lower(brand) IN (${filteredBrands.map(b => `'${b.trim().toLowerCase()}'`).join(',')})`);
        }
    }
    return conds.length > 0 ? ' AND ' + conds.join(' AND ') : '';
};

/**
 * Get current Indian Standard Time (IST) as formatted DateTime string (YYYY-MM-DD HH:mm:ss)
 */
const getISTDateTimeString = () => {
    const now = new Date();
    const istOffsetMs = 5.5 * 60 * 60 * 1000;
    const istTime = new Date(now.getTime() + (now.getTimezoneOffset() * 60000) + istOffsetMs);
    const year = istTime.getFullYear();
    const month = String(istTime.getMonth() + 1).padStart(2, '0');
    const day = String(istTime.getDate()).padStart(2, '0');
    const hours = String(istTime.getHours()).padStart(2, '0');
    const minutes = String(istTime.getMinutes()).padStart(2, '0');
    const seconds = String(istTime.getSeconds()).padStart(2, '0');
    return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
};

/**
 * Helper to get currency symbol based on database name.
 * Uses AED for 'hayatna' and Rupees (₹) for all other client databases.
 */
const getCurrencySymbol = (dbName) => {
    if (!dbName) return '₹';
    const lower = String(dbName).toLowerCase().trim();
    if (lower === 'hayatna') {
        return 'AED ';
    }
    return '₹';
};

/**
 * Helper to check if enough time has passed since last_email_sent or last_whatsapp_msg_sent according to alert_frequency
 * - Real-time: Always send (no frequency delay)
 * - Minutes: Requires >= N minutes elapsed since last dispatch
 * - Hourly: Requires >= 1 hour (3600 sec) elapsed since last dispatch
 * - Daily: Requires >= 24 hours (86400 sec) elapsed since last dispatch
 * - Weekly: Requires >= 7 days (604800 sec) elapsed since last dispatch
 */
const shouldSendBasedOnFrequency = (lastSentDateStr, alertFrequency) => {
    // If no message has ever been sent, dispatch immediately when condition triggers
    if (!lastSentDateStr || String(lastSentDateStr).includes('\\N') || String(lastSentDateStr).trim() === '' || String(lastSentDateStr).startsWith('1970')) {
        return { allowed: true, reason: 'First dispatch' };
    }

    // Parse lastSentDateStr into Date object
    const normalizedStr = String(lastSentDateStr).replace(' ', 'T');
    const lastSentDate = new Date(normalizedStr);

    if (isNaN(lastSentDate.getTime())) {
        return { allowed: true, reason: 'Invalid last dispatch date, allowing dispatch' };
    }

    const now = new Date();
    const diffMs = now.getTime() - lastSentDate.getTime();
    const diffMins = Math.floor(diffMs / (60 * 1000));
    const diffHours = (diffMs / (60 * 60 * 1000)).toFixed(1);

    const freqLower = String(alertFrequency || '').toLowerCase().trim();

    if (freqLower.includes('real-time') || freqLower.includes('realtime') || freqLower.includes('real time')) {
        return { allowed: true, reason: 'Real-time frequency' };
    }

    // Custom minute parsing (e.g. "30 minutes", "15 mins")
    const matchMins = freqLower.match(/(\d+)\s*(min|minute)/);
    if (matchMins) {
        const requiredMins = parseInt(matchMins[1], 10);
        const requiredMs = requiredMins * 60 * 1000;
        if (diffMs >= requiredMs) {
            return { allowed: true, reason: `${requiredMins}-minute frequency met (${diffMins} mins passed)` };
        } else {
            const minsRemaining = Math.ceil((requiredMs - diffMs) / (60 * 1000));
            return {
                allowed: false,
                reason: `Frequency is ${requiredMins} minutes. Only ${diffMins} mins passed since last dispatch (${lastSentDateStr} IST). Waiting ${minsRemaining} more mins.`
            };
        }
    }

    if (freqLower.includes('hourly') || freqLower.includes('hour')) {
        const oneHourMs = 60 * 60 * 1000;
        if (diffMs >= oneHourMs) {
            return { allowed: true, reason: `Hourly frequency met (${diffHours} hrs passed)` };
        } else {
            const minsRemaining = Math.ceil((oneHourMs - diffMs) / (60 * 1000));
            return {
                allowed: false,
                reason: `Frequency is Hourly. Only ${diffMins} mins passed since last dispatch (${lastSentDateStr} IST). Waiting ${minsRemaining} more mins.`
            };
        }
    }

    if (freqLower.includes('daily') || freqLower.includes('day')) {
        const oneDayMs = 24 * 60 * 60 * 1000;
        if (diffMs >= oneDayMs) {
            return { allowed: true, reason: `Daily frequency met (${diffHours} hrs passed)` };
        } else {
            const hoursRemaining = ((oneDayMs - diffMs) / (60 * 60 * 1000)).toFixed(1);
            return {
                allowed: false,
                reason: `Frequency is Daily. Only ${diffHours} hrs passed since last dispatch (${lastSentDateStr} IST). Waiting ${hoursRemaining} more hours.`
            };
        }
    }

    if (freqLower.includes('twice a month') || freqLower.includes('bi-monthly') || freqLower.includes('bimonthly') || freqLower.includes('15 day')) {
        const biMonthlyMs = 15 * 24 * 60 * 60 * 1000;
        const daysPassed = (diffMs / (24 * 60 * 60 * 1000)).toFixed(1);
        if (diffMs >= biMonthlyMs) {
            return { allowed: true, reason: `Twice a Month frequency met (${daysPassed} days passed)` };
        } else {
            const daysRemaining = ((biMonthlyMs - diffMs) / (24 * 60 * 60 * 1000)).toFixed(1);
            return {
                allowed: false,
                reason: `Frequency is Twice a Month (every 15 days). Only ${daysPassed} days passed since last dispatch (${lastSentDateStr} IST). Waiting ${daysRemaining} more days.`
            };
        }
    }

    if (freqLower.includes('weekly') || freqLower.includes('week')) {
        const oneWeekMs = 7 * 24 * 60 * 60 * 1000;
        if (diffMs >= oneWeekMs) {
            return { allowed: true, reason: `Weekly frequency met` };
        } else {
            const daysRemaining = ((oneWeekMs - diffMs) / (24 * 60 * 60 * 1000)).toFixed(1);
            return {
                allowed: false,
                reason: `Frequency is Weekly. Only ${diffHours} hrs passed since last dispatch (${lastSentDateStr} IST). Waiting ${daysRemaining} more days.`
            };
        }
    }

    return { allowed: true, reason: 'Default fallback' };
};

/**
 * Task executed every 2 minutes.
 * Iterates over each alert in tb_alert one by one:
 * 1. Resolves db_name using STRICT EXACT string match on the alert's db_id against tb_database.
 * 2. Evaluates the 4 condition presets across rb_pdp_olap and rb_pm_olap tables.
 * 3. Checks alert_frequency cooldown against last_email_sent.
 * 4. Sends alert email via Outlook SMTP if trigger conditions match and recipient email is entered.
 * 5. Saves current IST timestamp to last_email_sent column in ClickHouse.
 */
export const runEmailAlertsJob = async (targetAlertId = null) => {
    const istNow = getISTDateTimeString();
    console.log(`[AlertCron ${istNow} IST] Running ${targetAlertId ? `targeted alert check for id "${targetAlertId}"` : 'scheduled email alerts job'}...`);

    const transporter = getTransporter();
    if (!transporter) {
        console.error('[AlertCron] Aborting job: Nodemailer transporter is not configured');
        return;
    }

    try {
        // 1. Fetch database mappings (db_id -> db_name + logo_url)
        const dbList = await queryAdminDB(`
            SELECT toString(db_id) as db_id, db_name, logo_url 
            FROM tb_database
        `);

        const dbMap = new Map();
        const logoMap = new Map();
        for (const row of dbList) {
            dbMap.set(row.db_id, row.db_name);
            logoMap.set(row.db_id, row.logo_url || '');
        }

        // 2. Fetch configured alert(s) with last_email_sent, alert_frequency, and scheduled_day
        let alertQuery = `
            SELECT 
                toString(id) as id,
                toString(db_id) as db_id,
                send_email,
                whatsapp_no,
                alert_name,
                alert_type,
                platforms,
                brands,
                conditional_operator,
                threshold_value,
                benchmark_period,
                alert_frequency,
                severity_level,
                scheduled_day,
                sku_scope,
                toString(last_email_sent) as last_email_sent,
                toString(last_whatsapp_msg_sent) as last_whatsapp_msg_sent
            FROM tb_alert
        `;
        if (targetAlertId) {
            alertQuery += ` WHERE toString(id) = '${targetAlertId}'`;
        }
        const alerts = await queryAdminDB(alertQuery);

        if (alerts.length === 0) {
            console.log('[AlertCron] No active alert configurations found.');
            return;
        }

        console.log(`[AlertCron] Processing ${alerts.length} alert rules one by one...`);

        for (const alert of alerts) {
            // Strict exact string match on db_id
            const dbName = dbMap.get(alert.db_id);
            if (!dbName) {
                console.warn(`[AlertCron] No exact database match resolved for db_id: "${alert.db_id}". Skipping rule "${alert.alert_name}".`);
                continue;
            }

            const sendEmail = alert.send_email ? decrypt(alert.send_email) : '';
            const whatsappNo = alert.whatsapp_no ? decrypt(alert.whatsapp_no) : '';

            // User requirement: If user has NOT entered email or whatsapp number, then don't send
            if ((!sendEmail || !sendEmail.includes('@')) && (!whatsappNo || !whatsappNo.trim())) {
                console.log(`[AlertCron] Rule "${alert.alert_name}" has no email or WhatsApp entered. Skipping notification.`);
                continue;
            }

            const currency = getCurrencySymbol(dbName);
            const alertType = (alert.alert_type || 'low_osa').toLowerCase();

            // ── CATEGORY PERFORMANCE SUMMARY HANDLER ─────────────────────────
            // When alert_type is 'category_perf_summary', this is a scheduled
            // weekly digest (not condition-triggered). It fires on the
            // scheduled_day and sends the category performance summary email.
            if (alertType === 'category_perf_summary' || alertType.includes('category_perf_summary')) {
                try {
                    // 1. Check if today is the scheduled day
                    const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
                    const now = new Date();
                    const istOffsetMs = 5.5 * 60 * 60 * 1000;
                    const istNow = new Date(now.getTime() + (now.getTimezoneOffset() * 60000) + istOffsetMs);
                    const todayDayName = dayNames[istNow.getDay()];
                    const scheduledDay = (alert.scheduled_day || '').trim();

                    if (scheduledDay && scheduledDay.toLowerCase() !== todayDayName.toLowerCase()) {
                        console.log(`[AlertCron] Performance Summary "${alert.alert_name}" scheduled for ${scheduledDay}, today is ${todayDayName}. Skipping.`);
                        continue;
                    }

                    // 2. Enforce strict ONCE-PER-DAY logic for scheduled summaries
                    if (!sendEmail || !sendEmail.includes('@')) {
                        console.log(`[AlertCron] Performance Summary "${alert.alert_name}" has no email. Skipping.`);
                        continue;
                    }

                    const fmtDate = (d) => {
                        const y = d.getFullYear();
                        const m = String(d.getMonth() + 1).padStart(2, '0');
                        const dd = String(d.getDate()).padStart(2, '0');
                        return `${y}-${m}-${dd}`;
                    };
                    const todayStr = fmtDate(istNow);

                    let alreadySentToday = false;
                    if (alert.last_email_sent && !String(alert.last_email_sent).includes('\\N')) {
                        const normalizedStr = String(alert.last_email_sent).replace(' ', 'T');
                        const lastSentDate = new Date(normalizedStr);
                        if (!isNaN(lastSentDate.getTime())) {
                            if (fmtDate(lastSentDate) === todayStr) {
                                alreadySentToday = true;
                            }
                        }
                    }

                    if (alreadySentToday) {
                        console.log(`[AlertCron] Performance Summary "${alert.alert_name}" already sent today (${todayStr}). Skipping.`);
                        continue;
                    }

                    // 3. Determine platforms to iterate
                    const alertPlatforms = (Array.isArray(alert.platforms) && alert.platforms.length > 0)
                        ? alert.platforms.filter(p => p && p !== 'All Platforms')
                        : [];

                    if (alertPlatforms.length === 0) {
                        console.warn(`[AlertCron] Performance Summary "${alert.alert_name}" has no specific platforms. Skipping.`);
                        continue;
                    }

                    // 4. Get CW date range for display (uses same Sun-Sat logic as other alerts)
                    const isRolling = alertType.endsWith('_weekly');
                    const dateRange = await getCWDateRange(dbName, alertPlatforms[0], 'rb_pdp_olap', isRolling);
                    console.log(`[AlertCron] 📊 Performance Summary "${alert.alert_name}" on ${dbName} | CW: ${dateRange.cwStart} – ${dateRange.cwEnd} | PW: ${dateRange.pwStart} – ${dateRange.pwEnd}`);

                    // 5. Fetch KPIs per platform per category (CW/L4W computed inside data service)
                    let platformCategoryCards = [];
                    for (const plat of alertPlatforms) {
                        try {
                            const categoryData = await fetchAllPlatformCategoryKPIs(
                                dbName, plat, alert.brands, isRolling
                            );
                            for (const catData of categoryData) {
                                platformCategoryCards.push({
                                    platform: plat,
                                    categoryName: catData.categoryName,
                                    kpis: catData.kpis
                                });
                            }
                        } catch (kpiErr) {
                            console.error(`[AlertCron] Failed to fetch KPIs for ${plat} on ${dbName}:`, kpiErr.message);
                        }
                    }

                    if (platformCategoryCards.length === 0) {
                        console.warn(`[AlertCron] No KPI data returned for any platform/category in "${alert.alert_name}". Skipping email.`);
                        continue;
                    }

                    // 6. Generate HTML
                    const logoUrl = logoMap.get(alert.db_id) || '';
                    const companyDisplayName = dbName ? (dbName.charAt(0).toUpperCase() + dbName.slice(1)) : 'Company';

                    const emailHtml = generateCategoryPerfSummaryEmailHtml({
                        logoUrl,
                        companyName: companyDisplayName,
                        cwStart: dateRange.cwStart,
                        cwEnd: dateRange.cwEnd,
                        l4wStart: dateRange.pwStart,
                        l4wEnd: dateRange.pwEnd,
                        currency,
                        platformCategoryCards,
                    });

                    // 7. Send email
                    const fromEmail = process.env.SMTP_USER || process.env.ALERT_EMAIL || process.env.Alert_email || 'business@trailytics.com';
                    try {
                        const sent = await sendAlertEmailToRecipients(transporter, {
                            fromEmail,
                            fromName: 'Trailytics Alerts',
                            recipientEmailsStr: sendEmail,
                            subject: `📊 Performance Summary: ${alert.alert_name} — ${companyDisplayName}`,
                            text: `Hi,\n\nYour weekly Performance Summary for ${companyDisplayName} is ready.\n\nPlatforms: ${alertPlatforms.join(', ')}\nData as of: ${dateRange.cwEnd}\n\nBest regards,\nTrailytics Team`,
                            html: emailHtml,
                        });

                        if (sent) {
                            const istDateTimeStr = getISTDateTimeString();
                            const updateQuery = `
                                ALTER TABLE admin_master.tb_alert
                                UPDATE last_email_sent = parseDateTimeBestEffort('${istDateTimeStr}')
                                WHERE id = toUUID('${alert.id}')
                            `;
                            await queryAdminDB(updateQuery);
                            console.log(`[AlertCron] Saved last_email_sent for Performance Summary "${alert.alert_name}": ${istDateTimeStr} IST`);
                        }
                    } catch (sendErr) {
                        console.error(`[AlertCron] Failed to send Performance Summary email to ${sendEmail}:`, sendErr.message);
                    }
                } catch (perfErr) {
                    console.error(`[AlertCron] Performance Summary error for "${alert.alert_name}" on ${dbName}:`, perfErr.message);
                }
                continue; // Skip the regular alert flow for performance_summary
            }

            // ── PTD PERFORMANCE SUMMARY HANDLER ──────────────────────────────
            // alert_type = 'ptd_perf_summary' → period-to-date digest (CP vs PP).
            // Fires daily; deduped via last_email_sent (once per day).
            if (alertType === 'ptd_perf_summary' || alertType.includes('ptd_perf_summary')) {
                try {
                    // 1. Once-per-day guard
                    if (!sendEmail || !sendEmail.includes('@')) {
                        console.log(`[AlertCron] PTD Summary "${alert.alert_name}" has no email. Skipping.`);
                        continue;
                    }

                    const fmtDate = (d) => {
                        const y = d.getFullYear();
                        const m = String(d.getMonth() + 1).padStart(2, '0');
                        const dd = String(d.getDate()).padStart(2, '0');
                        return `${y}-${m}-${dd}`;
                    };
                    const now = new Date();
                    const istOffsetMs = 5.5 * 60 * 60 * 1000;
                    const istNow = new Date(now.getTime() + (now.getTimezoneOffset() * 60000) + istOffsetMs);
                    const todayStr = fmtDate(istNow);

                    // Optional: day-of-week schedule check (same as category_perf_summary)
                    const scheduledDay = (alert.scheduled_day || '').trim();
                    if (scheduledDay) {
                        const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
                        const todayDayName = dayNames[istNow.getDay()];
                        if (scheduledDay.toLowerCase() !== todayDayName.toLowerCase()) {
                            console.log(`[AlertCron] PTD Summary "${alert.alert_name}" scheduled for ${scheduledDay}, today is ${todayDayName}. Skipping.`);
                            continue;
                        }
                    }

                    let alreadySentToday = false;
                    if (alert.last_email_sent && !String(alert.last_email_sent).includes('\\N')) {
                        const normalizedStr = String(alert.last_email_sent).replace(' ', 'T');
                        const lastSentDate = new Date(normalizedStr);
                        if (!isNaN(lastSentDate.getTime()) && fmtDate(lastSentDate) === todayStr) {
                            alreadySentToday = true;
                        }
                    }
                    if (alreadySentToday) {
                        console.log(`[AlertCron] PTD Summary "${alert.alert_name}" already sent today. Skipping.`);
                        continue;
                    }

                    // 2. Determine platforms
                    const alertPlatforms = (Array.isArray(alert.platforms) && alert.platforms.length > 0)
                        ? alert.platforms.filter(p => p && p !== 'All Platforms')
                        : [];

                    if (alertPlatforms.length === 0) {
                        console.warn(`[AlertCron] PTD Summary "${alert.alert_name}" has no platforms. Skipping.`);
                        continue;
                    }

                    // 3. Fetch PTD KPIs (period-based)
                    console.log(`[AlertCron] 📊 PTD Summary "${alert.alert_name}" on ${dbName} | Platforms: ${alertPlatforms.join(', ')}`);
                    const { platformCards, cpStart, cpEnd, ppStart, ppEnd } = await fetchPTDPlatformKPIs(dbName, alertPlatforms);

                    if (!platformCards || platformCards.length === 0) {
                        console.warn(`[AlertCron] PTD Summary "${alert.alert_name}": no platform data. Skipping email.`);
                        continue;
                    }

                    // 4. Generate HTML
                    const logoUrl = logoMap.get(alert.db_id) || '';
                    const companyDisplayName = dbName ? (dbName.charAt(0).toUpperCase() + dbName.slice(1)) : 'Company';

                    const emailHtml = generatePtdPerfSummaryEmailHtml({
                        logoUrl,
                        companyName: companyDisplayName,
                        cpStart,
                        cpEnd,
                        ppStart,
                        ppEnd,
                        currency,
                        platformCards,
                    });

                    // 5. Send email
                    const fromEmail = process.env.SMTP_USER || process.env.ALERT_EMAIL || process.env.Alert_email || 'business@trailytics.com';
                    try {
                        const sent = await sendAlertEmailToRecipients(transporter, {
                            fromEmail,
                            fromName: 'Trailytics Alerts',
                            recipientEmailsStr: sendEmail,
                            subject: `📊 PTD Performance Summary: ${alert.alert_name} — ${companyDisplayName}`,
                            text: `Hi,\n\nYour Period-To-Date Performance Summary for ${companyDisplayName} is ready.\n\nPlatforms: ${alertPlatforms.join(', ')}\nCP: ${cpStart} – ${cpEnd}\nPP: ${ppStart} – ${ppEnd}\n\nBest regards,\nTrailytics Team`,
                            html: emailHtml,
                        });

                        if (sent) {
                            const istDateTimeStr = getISTDateTimeString();
                            await queryAdminDB(`
                                ALTER TABLE admin_master.tb_alert
                                UPDATE last_email_sent = parseDateTimeBestEffort('${istDateTimeStr}')
                                WHERE id = toUUID('${alert.id}')
                            `);
                            console.log(`[AlertCron] Saved last_email_sent for PTD Summary "${alert.alert_name}".`);
                        }
                    } catch (sendErr) {
                        console.error(`[AlertCron] Failed to send PTD Summary email to ${sendEmail}:`, sendErr.message);
                    }
                } catch (ptdErr) {
                    console.error(`[AlertCron] PTD Summary error for "${alert.alert_name}" on ${dbName}:`, ptdErr.message);
                }
                continue; // Skip regular alert flow
            }

            // ── REGULAR ALERT HANDLING (condition-based) ─────────────────────
            const pdpFilterClause = buildPdpFilterClause(alert.platforms, alert.brands);
            const pmFilterClause = buildPmFilterClause(alert.platforms, alert.brands);
            const kwFilterClause = buildKwFilterClause(alert.platforms, alert.brands);
            const threshold = (alert.threshold_value !== undefined && alert.threshold_value !== null && Number(alert.threshold_value) > 0)
                ? parseFloat(alert.threshold_value)
                : (alertType === 'npd_pareto_rating_alert' ? 3.5 : 85);

            let isTriggered = false;
            let metricDetails = {};
            let isDynamicAlert = false;
            let dynamicEmailData = null;

            try {
                // Rule 1: Low OSA Alert (low_osa, low_osa_percent)
                if (alertType === 'low_osa' || alertType === 'low_osa_percent') {
                    const pdpQuery = `
                        SELECT 
                            sum(ifNull(toFloat64OrZero(toString(neno_osa)), 0)) as neno,
                            sum(ifNull(toFloat64OrZero(toString(deno_osa)), 0)) as deno
                        FROM \`${dbName}\`.rb_pdp_olap
                        WHERE DATE = (SELECT MAX(DATE) FROM \`${dbName}\`.rb_pdp_olap WHERE DATE IS NOT NULL ${pdpFilterClause})
                        ${pdpFilterClause}
                    `;
                    const pdpStats = await queryAdminDB(pdpQuery);
                    const neno = parseFloat(pdpStats[0]?.neno) || 0;
                    const deno = parseFloat(pdpStats[0]?.deno) || 0;
                    const osa = deno > 0 ? (neno / deno) * 100 : 100;

                    isTriggered = evalCondition(osa, alert.conditional_operator, threshold);
                    const platLabel = getPlatformLabel(alert.platforms);
                    const platPrefix = platLabel ? `${platLabel} ` : '';
                    const opSym = formatOperatorSymbol(alert.conditional_operator);

                    metricDetails = {
                        ruleType: 'Low OSA Alert',
                        calculatedOSA: `${osa.toFixed(2)}%`,
                        conditionText: `${platPrefix}OSA (${osa.toFixed(2)}%) ${opSym} ${threshold}%`,
                    };
                }
                // Rule 1b: Low OSA Alert (Bottom % City Level)
                else if (alertType === 'low_osa_bottom_city' || alertType === 'low_osa_bottom_city_weekly') {
                    isDynamicAlert = true;
                    const isRolling = alertType.endsWith('_weekly');
                    const pct = (threshold / 100).toFixed(2);
                    const pdpQuery = `
                        WITH
                            latest_date AS (
                                SELECT MAX(DATE) AS max_date
                                FROM \`${dbName}\`.rb_pdp_olap
                                WHERE DATE IS NOT NULL ${pdpFilterClause} AND Comp_flag = 0
                            ),
                            week_boundaries AS (
                                SELECT
                                    max_date,
                                    ${isRolling ? 'max_date - INTERVAL 6 DAY' : 'subtractDays(max_date, toDayOfWeek(max_date) % 7 + 7)'} AS current_week_start
                                FROM latest_date
                            ),
                            weekly_city_stats AS (
                                SELECT
                                    Platform, Location AS City,
                                    ${isRolling ? 'if(DATE >= (SELECT current_week_start FROM week_boundaries LIMIT 1), \'cw\', \'pw\')' : 'subtractDays(DATE, toDayOfWeek(DATE) % 7)'} AS week_start,
                                    sum(ifNull(toFloat64OrZero(toString(neno_osa)), 0)) AS neno,
                                    sum(ifNull(toFloat64OrZero(toString(deno_osa)), 0)) AS deno,
                                    sum(ifNull(toFloat64OrZero(toString(Sales)), 0)) AS sales
                                FROM \`${dbName}\`.rb_pdp_olap
                                WHERE DATE IS NOT NULL ${pdpFilterClause} AND Comp_flag = 0
                                  AND Location IS NOT NULL AND lower(Location) NOT IN ('other', 'others', 'null', 'undefined', '')
                                  ${isRolling ? 'AND DATE >= (SELECT current_week_start FROM week_boundaries LIMIT 1) - INTERVAL 14 DAY' : ''}
                                GROUP BY Platform, City, week_start
                            ),
                            weekly_osa AS (
                                SELECT
                                    Platform, City, week_start, sales,
                                    if(deno > 0, neno / deno * 100, 100) AS osa
                                FROM weekly_city_stats
                            ),
                            current_week AS (
                                SELECT w.Platform, w.City, w.osa
                                FROM weekly_osa w
                                CROSS JOIN week_boundaries b
                                WHERE w.week_start = ${isRolling ? '\'cw\'' : 'b.current_week_start'}
                            ),
                            pw_city AS (
                                SELECT w.Platform, w.City, w.osa AS pw_osa, w.sales AS pw_sales
                                FROM weekly_osa w
                                CROSS JOIN week_boundaries b
                                WHERE ${isRolling ? 'w.week_start = \'pw\'' : 'w.week_start = b.current_week_start - INTERVAL 7 DAY'}
                            ),
                            city_metrics AS (
                                SELECT
                                    c.Platform, c.City, c.osa, l.pw_osa AS pw_avg, c.osa - l.pw_osa AS delta
                                FROM current_week c
                                LEFT JOIN pw_city l ON c.Platform = l.Platform AND c.City = l.City
                            ),
                            bottom_threshold AS (
                                SELECT Platform, quantile(${pct})(osa) AS threshold
                                FROM city_metrics
                                GROUP BY Platform
                            )
                        SELECT
                            m.Platform, m.City, m.osa, m.pw_avg, m.delta
                        FROM city_metrics m
                        INNER JOIN bottom_threshold t ON m.Platform = t.Platform
                        WHERE m.osa <= t.threshold AND (m.osa > 0 OR t.threshold = 0)
                        ORDER BY m.Platform, m.delta ASC, m.osa ASC
                        LIMIT 10 BY m.Platform
                    `;
                    const aggQuery = `
                        WITH
                            latest_date AS (
                                SELECT MAX(DATE) AS max_date
                                FROM \`${dbName}\`.rb_pdp_olap
                                WHERE DATE IS NOT NULL ${pdpFilterClause} AND Comp_flag = 0
                            ),
                            week_boundaries AS (
                                SELECT max_date, ${isRolling ? 'max_date - INTERVAL 6 DAY' : 'subtractDays(max_date, toDayOfWeek(max_date) % 7 + 7)'} AS current_week_start
                                FROM latest_date
                            ),
                            weekly_stats AS (
                                SELECT
                                    ${isRolling ? 'if(DATE >= (SELECT current_week_start FROM week_boundaries LIMIT 1), \'cw\', \'pw\')' : 'subtractDays(DATE, toDayOfWeek(DATE) % 7)'} AS week_start,
                                    sum(ifNull(toFloat64OrZero(toString(neno_osa)), 0)) AS neno,
                                    sum(ifNull(toFloat64OrZero(toString(deno_osa)), 0)) AS deno
                                FROM \`${dbName}\`.rb_pdp_olap
                                WHERE DATE IS NOT NULL ${pdpFilterClause} AND Comp_flag = 0
                                  ${isRolling ? 'AND DATE >= (SELECT current_week_start FROM week_boundaries LIMIT 1) - INTERVAL 14 DAY' : ''}
                                GROUP BY week_start
                            ),
                            weekly_osa AS (
                                SELECT week_start, if(deno > 0, neno / deno * 100, 100) AS osa
                                FROM weekly_stats
                            )
                        SELECT
                            (SELECT osa FROM weekly_osa CROSS JOIN week_boundaries WHERE week_start = ${isRolling ? '\'cw\'' : 'current_week_start'}) AS cw_osa,
                            (SELECT osa FROM weekly_osa CROSS JOIN week_boundaries WHERE ${isRolling ? 'week_start = \'pw\'' : 'week_start = current_week_start - INTERVAL 7 DAY'}) AS pw_osa
                    `;
                    const [pdpStats, aggStats] = await Promise.all([
                        queryAdminDB(pdpQuery),
                        queryAdminDB(aggQuery)
                    ]);
                    const bottomCities = pdpStats;
                    isTriggered = bottomCities.length > 0;

                    const cwOsa = parseFloat(aggStats[0]?.cw_osa) || 0;
                    const pwOsa = parseFloat(aggStats[0]?.pw_osa) || 0;
                    const aggDelta = cwOsa - pwOsa;

                    const platLabel = getPlatformLabel(alert.platforms);
                    const platPrefix = platLabel ? `${platLabel} ` : '';

                    metricDetails = {
                        ruleType: 'Low OSA Alert (Bottom % City Level)',
                        calculatedOSA: cwOsa.toFixed(2) + '%',
                        aggDelta: aggDelta.toFixed(2),
                        conditionText: `${platPrefix}Bottom ${threshold}% cities by OSA (Platform-wise)`,
                    };

                    if (isTriggered) {
                        const platforms = [...new Set(bottomCities.map(c => c.Platform))];
                        dynamicEmailData = platforms.map(plat => {
                            const platCities = bottomCities.filter(c => c.Platform === plat).slice(0, 10);
                            return {
                                platformName: plat,
                                headers: ['City Name', 'CW OSA %', 'PW OSA %', 'Delta'],
                                rows: platCities.map(c => [
                                    c.City || 'Unknown',
                                    parseFloat(c.osa).toFixed(2) + '%',
                                    parseFloat(c.pw_avg || 0).toFixed(2) + '%',
                                    parseFloat(c.delta || 0).toFixed(2) + '%'
                                ])
                            };
                        });
                    }
                }
                // Rule 1c: Low OSA Alert (Bottom % Product Level)
                else if (alertType === 'low_osa_bottom_product' || alertType === 'low_osa_bottom_product_weekly') {
                    isDynamicAlert = true;
                    const isRolling = alertType.endsWith('_weekly');
                    const pct = (threshold / 100).toFixed(2);
                    const isEmami = dbName && dbName.toLowerCase().includes('emami');
                    const skuScope = (alert.sku_scope || '').toLowerCase().trim(); // 'top_sku' | 'all_sku'

                    let emamiSkuFilter = '';
                    if (isEmami) {
                        if (skuScope === 'all_sku') {
                            emamiSkuFilter = `AND lower(Web_Pid) IN (SELECT lower(web_pid) FROM \`${dbName}\`.rb_sku_platform WHERE is_competitor = 0)`;
                        } else {
                            // Default to Top SKU for Emami (emsl_flag = '1')
                            emamiSkuFilter = `AND lower(Web_Pid) IN (SELECT lower(web_pid) FROM \`${dbName}\`.rb_sku_platform WHERE emsl_flag = '1')`;
                        }
                    }

                    const pdpQuery = `
                        WITH
                            latest_date AS (
                                SELECT MAX(DATE) AS max_date
                                FROM \`${dbName}\`.rb_pdp_olap
                                WHERE DATE IS NOT NULL ${pdpFilterClause} AND Comp_flag = 0
                            ),
                            week_boundaries AS (
                                SELECT
                                    max_date,
                                    ${isRolling ? 'max_date - INTERVAL 6 DAY' : 'subtractDays(max_date, toDayOfWeek(max_date) % 7 + 7)'} AS current_week_start
                                FROM latest_date
                            ),
                            weekly_product_stats AS (
                                SELECT
                                    Platform, Web_Pid, any(Product) AS sku_name,
                                    ${isEmami
                            ? `if(lower(Web_Pid) IN (SELECT lower(web_pid) FROM \`${dbName}\`.rb_sku_platform WHERE emsl_flag = '1'), 1, 0) AS is_msl`
                            : `any(msl) AS is_msl`},
                                    ${isRolling ? 'if(DATE >= (SELECT current_week_start FROM week_boundaries LIMIT 1), \'cw\', \'pw\')' : 'subtractDays(DATE, toDayOfWeek(DATE) % 7)'} AS week_start,
                                    sum(ifNull(toFloat64OrZero(toString(neno_osa)), 0)) AS neno,
                                    sum(ifNull(toFloat64OrZero(toString(deno_osa)), 0)) AS deno
                                FROM \`${dbName}\`.rb_pdp_olap
                                WHERE DATE IS NOT NULL ${pdpFilterClause} AND Comp_flag = 0
                                  AND Product IS NOT NULL AND lower(Product) NOT IN ('other', 'others', 'null', 'undefined', '')
                                  ${emamiSkuFilter}
                                  ${isRolling ? 'AND DATE >= (SELECT current_week_start FROM week_boundaries LIMIT 1) - INTERVAL 14 DAY' : ''}
                                GROUP BY Platform, Web_Pid, week_start
                            ),
                            weekly_osa AS (
                                SELECT
                                    Platform, Web_Pid, sku_name AS Product, is_msl AS msl, week_start,
                                    if(deno > 0, neno / deno * 100, 100) AS osa
                                FROM weekly_product_stats
                            ),
                            current_week AS (
                                SELECT w.Platform, w.Web_Pid, w.Product, w.msl, w.osa
                                FROM weekly_osa w
                                CROSS JOIN week_boundaries b
                                WHERE w.week_start = ${isRolling ? '\'cw\'' : 'b.current_week_start'}
                            ),
                            pw_product AS (
                                SELECT w.Platform, w.Web_Pid, w.osa AS pw_avg
                                FROM weekly_osa w
                                CROSS JOIN week_boundaries b
                                WHERE ${isRolling ? 'w.week_start = \'pw\'' : 'w.week_start = b.current_week_start - INTERVAL 7 DAY'}
                                GROUP BY w.Platform, w.Web_Pid, w.osa
                            ),
                            product_metrics AS (
                                SELECT
                                    c.Platform, c.Web_Pid, c.Product, c.msl, c.osa, l.pw_avg, c.osa - l.pw_avg AS delta
                                FROM current_week c
                                LEFT JOIN pw_product l ON c.Platform = l.Platform AND c.Web_Pid = l.Web_Pid
                            ),
                            bottom_threshold AS (
                                SELECT Platform, quantile(${pct})(osa) AS threshold
                                FROM product_metrics
                                GROUP BY Platform
                            )
                        SELECT
                            m.Platform, m.Web_Pid, m.Product, m.msl, m.osa, m.pw_avg, m.delta
                        FROM product_metrics m
                        INNER JOIN bottom_threshold t ON m.Platform = t.Platform
                        WHERE m.osa <= t.threshold AND (m.osa > 0 OR t.threshold = 0)
                        ORDER BY m.Platform, m.delta ASC, m.osa ASC
                        LIMIT 10 BY m.Platform
                    `;
                    const aggQuery = `
                        WITH
                            latest_date AS (
                                SELECT MAX(DATE) AS max_date
                                FROM \`${dbName}\`.rb_pdp_olap
                                WHERE DATE IS NOT NULL ${pdpFilterClause} AND Comp_flag = 0
                            ),
                            week_boundaries AS (
                                SELECT max_date, ${isRolling ? 'max_date - INTERVAL 6 DAY' : 'subtractDays(max_date, toDayOfWeek(max_date) % 7 + 7)'} AS current_week_start
                                FROM latest_date
                            ),
                            weekly_stats AS (
                                SELECT
                                    ${isRolling ? 'if(DATE >= (SELECT current_week_start FROM week_boundaries LIMIT 1), \'cw\', \'pw\')' : 'subtractDays(DATE, toDayOfWeek(DATE) % 7)'} AS week_start,
                                    sum(ifNull(toFloat64OrZero(toString(neno_osa)), 0)) AS neno,
                                    sum(ifNull(toFloat64OrZero(toString(deno_osa)), 0)) AS deno
                                FROM \`${dbName}\`.rb_pdp_olap
                                WHERE DATE IS NOT NULL ${pdpFilterClause} AND Comp_flag = 0
                                  AND Product IS NOT NULL AND lower(Product) NOT IN ('other', 'others', 'null', 'undefined', '')
                                  ${emamiSkuFilter}
                                  ${isRolling ? 'AND DATE >= (SELECT current_week_start FROM week_boundaries LIMIT 1) - INTERVAL 14 DAY' : ''}
                                GROUP BY week_start
                            ),
                            weekly_osa AS (
                                SELECT week_start, if(deno > 0, neno / deno * 100, 100) AS osa
                                FROM weekly_stats
                            )
                        SELECT
                            (SELECT osa FROM weekly_osa CROSS JOIN week_boundaries WHERE week_start = ${isRolling ? '\'cw\'' : 'current_week_start'}) AS cw_osa,
                            (SELECT osa FROM weekly_osa CROSS JOIN week_boundaries WHERE ${isRolling ? 'week_start = \'pw\'' : 'week_start = current_week_start - INTERVAL 7 DAY'}) AS pw_osa
                    `;
                    const [pdpStats, aggStats] = await Promise.all([
                        queryAdminDB(pdpQuery),
                        queryAdminDB(aggQuery)
                    ]);
                    const bottomProducts = pdpStats;
                    isTriggered = bottomProducts.length > 0;

                    const cwOsa = parseFloat(aggStats[0]?.cw_osa) || 0;
                    const pwOsa = parseFloat(aggStats[0]?.pw_osa) || 0;
                    const aggDelta = cwOsa - pwOsa;

                    const platLabel = getPlatformLabel(alert.platforms);
                    const platPrefix = platLabel ? `${platLabel} ` : '';
                    const scopeLabel = isEmami ? (skuScope === 'all_sku' ? 'All SKUs' : 'Top SKUs') : 'Platform-wise';

                    metricDetails = {
                        ruleType: 'Low OSA Alert (Bottom % Product Level)',
                        calculatedOSA: cwOsa.toFixed(2) + '%',
                        aggDelta: aggDelta.toFixed(2),
                        conditionText: `${platPrefix}Bottom ${threshold}% products by OSA (${scopeLabel})`,
                    };

                    if (isTriggered) {
                        const platforms = [...new Set(bottomProducts.map(p => p.Platform))];
                        dynamicEmailData = platforms.map(plat => {
                            const platProducts = bottomProducts.filter(p => p.Platform === plat).slice(0, 10);
                            return {
                                platformName: plat,
                                headers: ['Product Name', 'CW OSA %', 'PW OSA %', 'Delta', 'MSL Status'],
                                rows: platProducts.map(p => {
                                    let mslStatus = 'non-pareto';
                                    if (p.msl == 1 || p.msl == '1') {
                                        mslStatus = 'pareto';
                                    }
                                    return [
                                        p.Product || 'Unknown',
                                        parseFloat(p.osa).toFixed(2) + '%',
                                        parseFloat(p.pw_avg || 0).toFixed(2) + '%',
                                        parseFloat(p.delta || 0).toFixed(2) + '%',
                                        mslStatus
                                    ];
                                })
                            };
                        });
                    }
                }
                // Rule 1d: Keyword Delta SOS Alert
                else if (alertType === 'keyword_delta_sos' || alertType === 'keyword_delta_sos_weekly') {
                    isDynamicAlert = true;
                    const isRolling = alertType.endsWith('_weekly');
                    const kwQuery = `
                        WITH
                            -- Dynamic Delta threshold
                            ${threshold} AS delta_threshold,

                            latest_date AS (
                                SELECT
                                    MAX(DATE) AS max_date
                                FROM \`${dbName}\`.rb_kw_olap
                                WHERE DATE IS NOT NULL ${kwFilterClause}
                            ),

                            week_boundaries AS (
                                SELECT
                                    max_date,

                                    ${isRolling ? 'max_date - INTERVAL 6 DAY' : 'subtractDays(max_date, toDayOfWeek(max_date) % 7 + 7)'} AS current_week_start

                                FROM latest_date
                            ),

                            -- Latest completed Sunday-Saturday week
                            current_week AS (
                                SELECT
                                    lower(platform_name) AS platform,
                                    keyword AS keyword,
                                    keyword_type AS bcg,

                                    ROUND(
                                        sumIf(
                                            ifNull(overall, 0),
                                            flag = 1
                                        ) * 100.0
                                        /
                                        nullIf(
                                            sum(ifNull(overall, 0)),
                                            0
                                        ),
                                        2
                                    ) AS sos

                                FROM \`${dbName}\`.rb_kw_olap

                                CROSS JOIN week_boundaries b

                                WHERE
                                    DATE >= b.current_week_start
                                    AND DATE <= ${isRolling ? 'b.max_date' : 'b.current_week_start + INTERVAL 6 DAY'}
                                    ${kwFilterClause}
                                    AND keyword IS NOT NULL AND lower(keyword) NOT IN ('other', 'others', 'null', 'undefined', '')

                                GROUP BY
                                    lower(platform_name),
                                    keyword,
                                    keyword_type
                            ),

                            -- Previous completed Sunday-Saturday week (PW)
                            pw AS (
                                SELECT
                                    lower(platform_name) AS platform,
                                    keyword AS keyword,
                                    keyword_type AS bcg,

                                    ROUND(
                                        sumIf(
                                            ifNull(overall, 0),
                                            flag = 1
                                        ) * 100.0
                                        /
                                        nullIf(
                                            sum(ifNull(overall, 0)),
                                            0
                                        ),
                                        2
                                    ) AS pw_sos

                                FROM \`${dbName}\`.rb_kw_olap

                                CROSS JOIN week_boundaries b

                                WHERE
                                    DATE >= b.current_week_start - INTERVAL 7 DAY
                                    AND DATE < b.current_week_start
                                    ${kwFilterClause}
                                    AND keyword IS NOT NULL AND lower(keyword) NOT IN ('other', 'others', 'null', 'undefined', '')

                                GROUP BY
                                    lower(platform_name),
                                    keyword,
                                    keyword_type
                            ),

                            keyword_metrics AS (
                                SELECT
                                    c.platform,
                                    c.keyword,
                                    c.bcg,
                                    c.sos,
                                    p.pw_sos AS \`pw sos\`,

                                    -- PW SOS - Current Week SOS
                                    ROUND(
                                        p.pw_sos - c.sos,
                                        2
                                    ) AS delta

                                FROM current_week c

                                INNER JOIN pw p
                                    ON c.platform = p.platform
                                    AND c.keyword = p.keyword
                                    AND c.bcg = p.bcg
                            )

                        SELECT
                            platform,
                            keyword,
                            sos,
                            \`pw sos\`,
                            delta,
                            bcg

                        FROM keyword_metrics

                        WHERE
                            delta > delta_threshold

                        ORDER BY
                            platform,
                            bcg,
                            delta DESC
                        LIMIT 10 BY platform, bcg
                    `;

                    const aggKwQuery = `
                        WITH
                            latest_date AS (
                                SELECT MAX(DATE) AS max_date
                                FROM \`${dbName}\`.rb_kw_olap
                                WHERE DATE IS NOT NULL ${kwFilterClause}
                            ),
                            week_boundaries AS (
                                SELECT max_date, subtractDays(max_date, toDayOfWeek(max_date) % 7 + 7) AS current_week_start
                                FROM latest_date
                            ),
                            keyword_sos AS (
                                SELECT
                                    keyword AS keyword,
                                    keyword_type AS keyword_type,
                                    ROUND(
                                        sumIf(
                                            ifNull(overall, 0),
                                            flag = 1
                                        ) * 100.0
                                        /
                                        nullIf(
                                            sum(ifNull(overall, 0)),
                                            0
                                        ),
                                        2
                                    ) AS sos
                                FROM \`${dbName}\`.rb_kw_olap
                                CROSS JOIN week_boundaries b
                                WHERE DATE >= b.current_week_start AND DATE < b.current_week_start + INTERVAL 7 DAY ${kwFilterClause}
                                GROUP BY keyword, keyword_type
                            )
                        SELECT ROUND(avg(sos), 2) AS agg_sos FROM keyword_sos;
                    `;

                    const [kwStats, aggKwStats] = await Promise.all([
                        queryAdminDB(kwQuery),
                        queryAdminDB(aggKwQuery)
                    ]);
                    isTriggered = kwStats.length > 0;

                    const platLabel = getPlatformLabel(alert.platforms);
                    const platPrefix = platLabel ? `${platLabel} ` : '';

                    const overallCwSos = parseFloat(aggKwStats[0]?.agg_sos) || 0;

                    metricDetails = {
                        ruleType: 'Keyword Delta SOS',
                        calculatedOSA: isTriggered ? overallCwSos.toFixed(2) + '%' : '0%',
                        aggDelta: isTriggered ? (-parseFloat(kwStats[0].delta)).toFixed(2) : 0,
                        conditionText: `${platPrefix}Keyword SOS Delta > ${threshold} (Segmented by BCG)`,
                    };

                    if (isTriggered) {
                        try {
                            const platformsMap = new Map();
                            const selectedPlats = (Array.isArray(alert.platforms) && alert.platforms.length > 0)
                                ? alert.platforms.filter(p => p && p !== 'All Platforms')
                                : [];

                            kwStats.forEach(k => {
                                let platLabelLocal = (k.platform || 'Unknown').toLowerCase();
                                let bcgLabel = k.bcg || 'Uncategorized';

                                if (!platformsMap.has(platLabelLocal)) {
                                    platformsMap.set(platLabelLocal, new Map());
                                }
                                const bcgMap = platformsMap.get(platLabelLocal);
                                if (!bcgMap.has(bcgLabel)) {
                                    bcgMap.set(bcgLabel, []);
                                }

                                bcgMap.get(bcgLabel).push([
                                    k.keyword || 'Unknown',
                                    parseFloat(k.sos).toFixed(2) + '%',
                                    parseFloat(k['pw sos']).toFixed(2) + '%',
                                    (-parseFloat(k.delta)).toFixed(2) + '%'
                                ]);
                            });

                            dynamicEmailData = [];
                            for (const [platformNameLower, bcgMap] of platformsMap.entries()) {
                                const originalPlat = selectedPlats.find(p => p.toLowerCase() === platformNameLower) ||
                                    (platformNameLower.charAt(0).toUpperCase() + platformNameLower.slice(1));

                                const tables = [];
                                for (const [bcg, rows] of bcgMap.entries()) {
                                    if (rows && rows.length > 0) {
                                        tables.push({
                                            tableName: bcg,
                                            headers: ['Keyword', 'CW SOS %', 'PW SOS %', 'Delta'],
                                            rows: rows
                                        });
                                    }
                                }

                                if (tables.length > 0) {
                                    dynamicEmailData.push({
                                        platformName: originalPlat,
                                        tables
                                    });
                                }
                            }
                            console.log(`[AlertCron DEBUG] Successfully mapped dynamicEmailData. Length: ${dynamicEmailData.length}`);
                        } catch (mappingErr) {
                            console.error(`[AlertCron ERROR] Failed mapping dynamicEmailData for Keyword Delta SOS:`, mappingErr);
                        }
                    }
                }
                // Rule 2: Low OSA + Active Ads Alert (low_osa_ads)
                // (OSA from rb_pdp_olap, Ad Spend from rb_pm_olap, ignoring Campaign=Active)
                else if (alertType === 'low_osa_ads' || alertType.includes('ads')) {
                    // Check OSA from rb_pdp_olap
                    const pdpQuery = `
                        SELECT 
                            sum(ifNull(toFloat64OrZero(toString(neno_osa)), 0)) as neno,
                            sum(ifNull(toFloat64OrZero(toString(deno_osa)), 0)) as deno
                        FROM \`${dbName}\`.rb_pdp_olap
                        WHERE DATE = (SELECT MAX(DATE) FROM \`${dbName}\`.rb_pdp_olap WHERE DATE IS NOT NULL ${pdpFilterClause})
                        ${pdpFilterClause}
                    `;
                    const pdpStats = await queryAdminDB(pdpQuery);
                    const neno = parseFloat(pdpStats[0]?.neno) || 0;
                    const deno = parseFloat(pdpStats[0]?.deno) || 0;
                    const osa = deno > 0 ? (neno / deno) * 100 : 100;

                    // Check Ad Spend from rb_pm_olap
                    const pmQuery = `
                        SELECT 
                            sum(ifNull(toFloat64OrZero(toString(ad_spend)), 0)) as total_ad_spend
                        FROM \`${dbName}\`.rb_pm_olap
                        WHERE DATE = (SELECT MAX(DATE) FROM \`${dbName}\`.rb_pm_olap WHERE DATE IS NOT NULL ${pmFilterClause})
                        ${pmFilterClause}
                    `;
                    const pmStats = await queryAdminDB(pmQuery);
                    const adSpend = parseFloat(pmStats[0]?.total_ad_spend) || 0;

                    const isOsaMet = evalCondition(osa, alert.conditional_operator, threshold);
                    isTriggered = isOsaMet && adSpend > 0;

                    const platLabel = getPlatformLabel(alert.platforms);
                    const platPrefix = platLabel ? `${platLabel} ` : '';
                    const opSym = formatOperatorSymbol(alert.conditional_operator);

                    metricDetails = {
                        ruleType: 'Low OSA + Active Ads Alert',
                        calculatedOSA: `${osa.toFixed(2)}%`,
                        adSpend: `${currency}${adSpend.toFixed(2)}`,
                        conditionText: `${platPrefix}OSA (${osa.toFixed(2)}%) ${opSym} ${threshold}% AND Ad Spend (${currency}${adSpend.toFixed(2)}) > 0`,
                    };
                }
                // Rule 3: Sharp Promo/Discount Change Alert (promo_discount_change)
                else if (alertType === 'promo_discount_change' || alertType.includes('promo') || alertType.includes('discount')) {
                    // Check Discount from rb_pdp_olap (Current vs Baseline)
                    const discQuery = `
                        SELECT 
                            avg(ifNull(toFloat64OrZero(toString(Discount)), 0)) as curr_discount
                        FROM \`${dbName}\`.rb_pdp_olap
                        WHERE DATE = (SELECT MAX(DATE) FROM \`${dbName}\`.rb_pdp_olap WHERE DATE IS NOT NULL ${pdpFilterClause})
                        ${pdpFilterClause}
                    `;
                    const baseDiscQuery = `
                        SELECT 
                            avg(ifNull(toFloat64OrZero(toString(Discount)), 0)) as base_discount
                        FROM \`${dbName}\`.rb_pdp_olap
                        WHERE DATE < (SELECT MAX(DATE) FROM \`${dbName}\`.rb_pdp_olap WHERE DATE IS NOT NULL)
                          AND DATE >= subtractDays((SELECT MAX(DATE) FROM \`${dbName}\`.rb_pdp_olap WHERE DATE IS NOT NULL), 7)
                          ${pdpFilterClause}
                    `;
                    const [discStats, baseDiscStats] = await Promise.all([
                        queryAdminDB(discQuery),
                        queryAdminDB(baseDiscQuery)
                    ]);

                    const currDisc = parseFloat(discStats[0]?.curr_discount) || 0;
                    const baseDisc = parseFloat(baseDiscStats[0]?.base_discount) || 0;

                    const shiftPct = baseDisc > 0 ? Math.abs(((currDisc - baseDisc) / baseDisc) * 100) : Math.abs(currDisc - baseDisc);
                    isTriggered = shiftPct >= threshold;

                    const platLabel = getPlatformLabel(alert.platforms);
                    const platPrefix = platLabel ? `${platLabel} ` : '';

                    metricDetails = {
                        ruleType: 'Sharp Promo/Discount Change Alert',
                        currentDiscount: `${currDisc.toFixed(2)}%`,
                        baselineDiscount: `${baseDisc.toFixed(2)}%`,
                        discountShift: `${shiftPct.toFixed(2)}%`,
                        conditionText: `${platPrefix}Discount Shift (${shiftPct.toFixed(2)}%) >= ${threshold}% [Curr: ${currDisc.toFixed(2)}%, Base: ${baseDisc.toFixed(2)}%]`,
                    };
                }
                // Rule 4: Category Health Alert (category_health)
                else if (alertType === 'category_health' || alertType.includes('health')) {
                    // Check multi-metrics from rb_pdp_olap & rb_pm_olap
                    const pdpQuery = `
                        SELECT 
                            sum(ifNull(toFloat64OrZero(toString(neno_osa)), 0)) as neno,
                            sum(ifNull(toFloat64OrZero(toString(deno_osa)), 0)) as deno,
                            avg(ifNull(toFloat64OrZero(toString(Selling_Price)), 0)) as avg_price,
                            sum(ifNull(toFloat64OrZero(toString(Sales)), 0)) / nullIf(sum(ifNull(toFloat64OrZero(toString(Qty_Sold)), 0)), 0) as asp,
                            avg(ifNull(toFloat64OrZero(toString(Discount)), 0)) as avg_discount
                        FROM \`${dbName}\`.rb_pdp_olap
                        WHERE DATE = (SELECT MAX(DATE) FROM \`${dbName}\`.rb_pdp_olap WHERE DATE IS NOT NULL ${pdpFilterClause})
                        ${pdpFilterClause}
                    `;
                    const pmQuery = `
                        SELECT 
                            sum(ifNull(toFloat64OrZero(toString(ad_spend)), 0)) as total_ad_spend
                        FROM \`${dbName}\`.rb_pm_olap
                        WHERE DATE = (SELECT MAX(DATE) FROM \`${dbName}\`.rb_pm_olap WHERE DATE IS NOT NULL ${pmFilterClause})
                        ${pmFilterClause}
                    `;

                    const [pdpStats, pmStats] = await Promise.all([
                        queryAdminDB(pdpQuery),
                        queryAdminDB(pmQuery)
                    ]);

                    const neno = parseFloat(pdpStats[0]?.neno) || 0;
                    const deno = parseFloat(pdpStats[0]?.deno) || 0;
                    const osa = deno > 0 ? (neno / deno) * 100 : 100;
                    const price = parseFloat(pdpStats[0]?.avg_price) || 0;
                    const asp = parseFloat(pdpStats[0]?.asp) || price;
                    const discount = parseFloat(pdpStats[0]?.avg_discount) || 0;
                    const adSpend = parseFloat(pmStats[0]?.total_ad_spend) || 0;

                    // Health check: Triggered if OSA < threshold OR discount > threshold
                    isTriggered = osa < threshold || discount > threshold;

                    const platLabel = getPlatformLabel(alert.platforms);
                    const platPrefix = platLabel ? `${platLabel} ` : '';

                    const formattedAdSpend = `${currency}${Math.round(adSpend).toLocaleString('en-IN')}`;

                    metricDetails = {
                        ruleType: 'Category Health Alert',
                        calculatedOSA: `${osa.toFixed(2)}%`,
                        averagePrice: `${currency}${price.toFixed(2)}`,
                        averageASP: `${currency}${asp.toFixed(2)}`,
                        averageDiscount: `${discount.toFixed(2)}%`,
                        adSpend: formattedAdSpend,
                        conditionText: `${platPrefix}Category Health • OSA: ${osa.toFixed(2)}%, Discount: ${discount.toFixed(2)}%, Ad Spend: ${formattedAdSpend}`,
                    };
                }
                // Rule 4b: Average Selling Price vs Competition Alert (avg_selling_price_comp)
                else if (alertType === 'avg_selling_price_comp' || alertType === 'avg_selling_price_comp_weekly' || alertType.includes('selling_price') || alertType.includes('price_comp')) {
                    isDynamicAlert = true;
                    const latestDateStr = await getLatestDataDate(dbName);
                    const dateRanges = computeDateRanges(alert.benchmark_period, latestDateStr);

                    const priceData = await getSellingPriceCompData(
                        dbName,
                        alert.platforms,
                        alert.brands,
                        dateRanges.currentStart,
                        dateRanges.currentEnd,
                        dateRanges.prevStart,
                        dateRanges.prevEnd
                    );

                    const overallBrandCurr = parseFloat(priceData.overall?.overall_brand_curr) || 0;
                    const overallBrandPrev = parseFloat(priceData.overall?.overall_brand_prev) || 0;
                    const overallCompCurr = parseFloat(priceData.overall?.overall_comp_curr) || 0;
                    const overallCompPrev = parseFloat(priceData.overall?.overall_comp_prev) || 0;

                    const brandDelta = overallBrandCurr - overallBrandPrev;
                    const brandDeltaPct = overallBrandPrev > 0 ? (brandDelta / overallBrandPrev) * 100 : 0;

                    // Condition check: "email which is going to client should go only when the threshold value is less than the brand value picked by client"
                    // Threshold < Brand Value (meaning brandValue > threshold)
                    const brandValue = overallBrandCurr;
                    if (alert.conditional_operator === 'lt') {
                        isTriggered = brandValue < threshold;
                    } else {
                        // Default operator / 'gt': threshold < brandValue (i.e. brandValue > threshold)
                        isTriggered = threshold < brandValue;
                    }

                    const platLabel = getPlatformLabel(alert.platforms);
                    const platPrefix = platLabel ? `${platLabel} ` : '';
                    const opSym = formatOperatorSymbol(alert.conditional_operator) || '>';

                    metricDetails = {
                        ruleType: 'Average Selling Price vs Competition Alert',
                        calculatedOSA: `${currency}${overallBrandCurr.toFixed(2)}`,
                        aggDelta: `${brandDelta >= 0 ? '+' : ''}${currency}${brandDelta.toFixed(2)} (${brandDeltaPct >= 0 ? '+' : ''}${brandDeltaPct.toFixed(1)}%)`,
                        conditionText: `${platPrefix}Brand Avg SP (${currency}${overallBrandCurr.toFixed(2)}) ${opSym} Threshold (${currency}${threshold}) | Comp Avg SP: ${currency}${overallCompCurr.toFixed(2)}`,
                    };

                    if (isTriggered) {
                        const platformSummaries = priceData.platformSummary || [];
                        const detailedBrands = priceData.detailedBrands || [];

                        const distinctPlatforms = [...new Set(platformSummaries.map(p => p.Platform))];

                        dynamicEmailData = (distinctPlatforms.length > 0 ? distinctPlatforms : ['All Platforms']).map(plat => {
                            const platSummary = platformSummaries.find(p => p.Platform?.toLowerCase() === plat?.toLowerCase()) || {};
                            const pBrandCurr = parseFloat(platSummary.brand_curr_sp) || overallBrandCurr;
                            const pBrandPrev = parseFloat(platSummary.brand_prev_sp) || overallBrandPrev;
                            const pCompCurr = parseFloat(platSummary.comp_curr_sp) || overallCompCurr;
                            const pCompPrev = parseFloat(platSummary.comp_prev_sp) || overallCompPrev;

                            const pBrandDelta = pBrandCurr - pBrandPrev;
                            const pBrandDeltaPct = pBrandPrev > 0 ? (pBrandDelta / pBrandPrev) * 100 : 0;

                            const pCompDelta = pCompCurr - pCompPrev;
                            const pCompDeltaPct = pCompPrev > 0 ? (pCompDelta / pCompPrev) * 100 : 0;

                            const pGapCurr = pBrandCurr - pCompCurr;
                            const pGapPrev = pBrandPrev - pCompPrev;
                            const pGapDelta = pGapCurr - pGapPrev;
                            const pGapDeltaPct = pCompCurr > 0 ? (pGapCurr / pCompCurr) * 100 : 0;

                            const summaryRows = [
                                [
                                    'Our Brand(s) Avg SP',
                                    `${currency}${pBrandCurr.toFixed(2)}`,
                                    `${currency}${pBrandPrev.toFixed(2)}`,
                                    `${pBrandDelta >= 0 ? '+' : ''}${currency}${pBrandDelta.toFixed(2)}`,
                                    `${pBrandDeltaPct >= 0 ? '+' : ''}${pBrandDeltaPct.toFixed(2)}%`
                                ],
                                [
                                    'Competition Avg SP',
                                    `${currency}${pCompCurr.toFixed(2)}`,
                                    `${currency}${pCompPrev.toFixed(2)}`,
                                    `${pCompDelta >= 0 ? '+' : ''}${currency}${pCompDelta.toFixed(2)}`,
                                    `${pCompDeltaPct >= 0 ? '+' : ''}${pCompDeltaPct.toFixed(2)}%`
                                ],
                                [
                                    'Price Gap (Our vs Comp)',
                                    `${pGapCurr >= 0 ? '+' : ''}${currency}${pGapCurr.toFixed(2)}`,
                                    `${pGapPrev >= 0 ? '+' : ''}${currency}${pGapPrev.toFixed(2)}`,
                                    `${pGapDelta >= 0 ? '+' : ''}${currency}${pGapDelta.toFixed(2)}`,
                                    `${pGapDeltaPct >= 0 ? '+' : ''}${pGapDeltaPct.toFixed(2)}%`
                                ]
                            ];

                            const platBrands = detailedBrands.filter(b => b.Platform?.toLowerCase() === plat?.toLowerCase());
                            const brandRows = platBrands.map(b => {
                                const cSp = parseFloat(b.curr_sp) || 0;
                                const pSp = parseFloat(b.prev_sp) || 0;
                                const dSp = cSp - pSp;
                                const dPct = pSp > 0 ? (dSp / pSp) * 100 : 0;
                                return [
                                    b.Brand || 'Unknown',
                                    Number(b.Comp_flag) === 1 ? 'Competitor' : 'Our Brand',
                                    `${currency}${cSp.toFixed(2)}`,
                                    `${currency}${pSp.toFixed(2)}`,
                                    `${dSp >= 0 ? '+' : ''}${currency}${dSp.toFixed(2)}`,
                                    `${dPct >= 0 ? '+' : ''}${dPct.toFixed(2)}%`
                                ];
                            });

                            const tables = [
                                {
                                    tableName: 'Average Selling Price Overview (Brand vs Competition)',
                                    headers: ['Segment', 'Current Period', 'Previous Period', 'Delta', 'Change %'],
                                    rows: summaryRows
                                }
                            ];

                            if (brandRows.length > 0) {
                                tables.push({
                                    tableName: 'Brand & Competitor Price Breakdown',
                                    headers: ['Brand', 'Classification', 'Current SP', 'Previous SP', 'Delta', 'Change %'],
                                    rows: brandRows
                                });
                            }

                            return {
                                platformName: plat,
                                tables
                            };
                        });
                    }
                }
                // Rule 5: Low OSA – Product Level | vs Previous Day
                else if (alertType === 'low_osa_product') {
                    isDynamicAlert = true;
                    const isEmami = dbName && dbName.toLowerCase().includes('emami');
                    const skuScope = (alert.sku_scope || '').toLowerCase().trim();
                    let emamiSkuFilter = '';
                    if (isEmami) {
                        if (skuScope === 'all_sku') {
                            emamiSkuFilter = `AND lower(Web_Pid) IN (SELECT lower(web_pid) FROM \`${dbName}\`.rb_sku_platform WHERE is_competitor = 0)`;
                        } else {
                            emamiSkuFilter = `AND lower(Web_Pid) IN (SELECT lower(web_pid) FROM \`${dbName}\`.rb_sku_platform WHERE emsl_flag = '1')`;
                        }
                    }

                    const dropQuery = `
                        WITH 
                            available_dates AS (
                                SELECT DISTINCT DATE 
                                FROM \`${dbName}\`.rb_pdp_olap 
                                WHERE DATE IS NOT NULL AND Comp_flag = 0 ${pdpFilterClause}
                                ORDER BY DATE DESC 
                                LIMIT 2
                            ),
                            daily_sku_osa AS (
                                SELECT 
                                    Platform, Brand, Product as sku, DATE,
                                    sum(ifNull(toFloat64OrZero(toString(neno_osa)), 0)) as neno,
                                    sum(ifNull(toFloat64OrZero(toString(deno_osa)), 0)) as deno,
                                    if(deno > 0, neno / deno * 100, 100) as osa
                                FROM \`${dbName}\`.rb_pdp_olap
                                WHERE DATE IN (SELECT DATE FROM available_dates)
                                  AND Comp_flag = 0
                                  ${pdpFilterClause}
                                  ${emamiSkuFilter}
                                  AND Product IS NOT NULL AND lower(Product) NOT IN ('other', 'others', 'null', 'undefined', '')
                                GROUP BY Platform, Brand, sku, DATE
                            ),
                            dates_array AS (
                                SELECT groupArray(DATE) as arr FROM available_dates
                            ),
                            sku_dates AS (
                                SELECT 
                                    d.Platform, d.Brand, d.sku,
                                    maxIf(d.osa, d.DATE = (SELECT arr[1] FROM dates_array)) as osa_yesterday,
                                    maxIf(d.osa, d.DATE = (SELECT arr[2] FROM dates_array)) as osa_db_yesterday
                                FROM daily_sku_osa d
                                GROUP BY d.Platform, d.Brand, d.sku
                            )
                        SELECT 
                            Platform, Brand, sku, osa_yesterday, osa_db_yesterday, 
                            round(osa_yesterday - osa_db_yesterday, 2) as delta
                        FROM sku_dates
                        WHERE (osa_yesterday - osa_db_yesterday) <= -${threshold}
                        ORDER BY delta ASC
                        LIMIT 10 BY Platform
                    `;
                    const drops = await queryAdminDB(dropQuery);

                    isTriggered = drops.length > 0;

                    metricDetails = {
                        ruleType: 'Low OSA – Product Level | vs Previous Day',
                        calculatedOSA: 'N/A',
                        conditionText: `Daily SKU OSA Drop > ${threshold}%`,
                    };

                    if (isTriggered) {
                        const platforms = [...new Set(drops.map(d => d.Platform))];

                        // ── Overall OSA per platform for the latest date ──────
                        // Aggregate neno/deno across ALL SKUs for each platform
                        // on the most recent date to get a single platform OSA %.
                        const platListStr = platforms.map(p => `'${p.replace(/'/g, "\\'")}'`).join(',');
                        const overallOsaQuery = `
                            WITH latest_date AS (
                                SELECT MAX(DATE) AS d
                                FROM \`${dbName}\`.rb_pdp_olap
                                WHERE DATE IS NOT NULL AND Comp_flag = 0 ${pdpFilterClause}
                            )
                            SELECT
                                Platform,
                                round(
                                    sum(ifNull(toFloat64OrZero(toString(neno_osa)), 0)) /
                                    nullIf(sum(ifNull(toFloat64OrZero(toString(deno_osa)), 0)), 0) * 100,
                                1) AS overall_osa
                            FROM \`${dbName}\`.rb_pdp_olap
                            WHERE DATE = (SELECT d FROM latest_date)
                              AND Comp_flag = 0
                              AND Platform IN (${platListStr})
                              ${pdpFilterClause}
                            GROUP BY Platform
                        `;
                        let overallOsaMap = {};
                        try {
                            const overallRows = await queryAdminDB(overallOsaQuery);
                            overallRows.forEach(r => {
                                overallOsaMap[r.Platform] = parseFloat(r.overall_osa || 0).toFixed(1) + '%';
                            });
                        } catch (osaErr) {
                            console.warn(`[AlertCron] Overall OSA query failed for ${dbName}:`, osaErr.message);
                        }
                        // ─────────────────────────────────────────────────────

                        dynamicEmailData = platforms.map(plat => {
                            const platDrops = drops.filter(d => d.Platform === plat);
                            return {
                                platformName: plat,
                                overallOsa: overallOsaMap[plat] || null,
                                headers: ['SKU', 'Yesterday OSA', 'Day Before Yesterday OSA', 'Delta'],
                                rows: platDrops.map(d => [
                                    d.sku || 'Unknown',
                                    parseFloat(d.osa_yesterday || 0).toFixed(2) + '%',
                                    parseFloat(d.osa_db_yesterday || 0).toFixed(2) + '%',
                                    parseFloat(d.delta || 0).toFixed(2) + '%'
                                ]),
                                rawDrops: platDrops
                            };
                        });
                    }
                }
                // Rule 6: Low OSA – City Level | vs Previous Day
                else if (alertType === 'low_osa_city') {
                    isDynamicAlert = true;
                    const dropQuery = `
                        WITH 
                            available_dates AS (
                                SELECT DISTINCT DATE 
                                FROM \`${dbName}\`.rb_pdp_olap 
                                WHERE DATE IS NOT NULL AND Comp_flag = 0 ${pdpFilterClause}
                                ORDER BY DATE DESC 
                                LIMIT 2
                            ),
                            daily_city_osa AS (
                                SELECT 
                                    Platform, Brand, Location as city, DATE,
                                    sum(ifNull(toFloat64OrZero(toString(neno_osa)), 0)) as neno,
                                    sum(ifNull(toFloat64OrZero(toString(deno_osa)), 0)) as deno,
                                    if(deno > 0, neno / deno * 100, 100) as osa
                                FROM \`${dbName}\`.rb_pdp_olap
                                WHERE DATE IN (SELECT DATE FROM available_dates)
                                  AND Comp_flag = 0
                                  ${pdpFilterClause}
                                  AND Location IS NOT NULL AND lower(Location) NOT IN ('other', 'others', 'null', 'undefined', '')
                                GROUP BY Platform, Brand, city, DATE
                            ),
                            dates_array AS (
                                SELECT groupArray(DATE) as arr FROM available_dates
                            ),
                            city_dates AS (
                                SELECT 
                                    d.Platform, d.Brand, d.city,
                                    maxIf(d.osa, d.DATE = (SELECT arr[1] FROM dates_array)) as osa_yesterday,
                                    maxIf(d.osa, d.DATE = (SELECT arr[2] FROM dates_array)) as osa_db_yesterday
                                FROM daily_city_osa d
                                GROUP BY d.Platform, d.Brand, d.city
                            )
                        SELECT 
                            Platform, Brand, city, osa_yesterday, osa_db_yesterday, 
                            round(osa_yesterday - osa_db_yesterday, 2) as delta
                        FROM city_dates
                        WHERE (osa_yesterday - osa_db_yesterday) <= -${threshold}
                        ORDER BY delta ASC
                        LIMIT 10 BY Platform
                    `;
                    const drops = await queryAdminDB(dropQuery);

                    isTriggered = drops.length > 0;

                    metricDetails = {
                        ruleType: 'Low OSA – City Level | vs Previous Day',
                        calculatedOSA: 'N/A',
                        conditionText: `Daily City OSA Drop > ${threshold}%`,
                    };

                    if (isTriggered) {
                        const platforms = [...new Set(drops.map(d => d.Platform))];

                        // ── Overall OSA per platform for the latest date ──────
                        const platListStr = platforms.map(p => `'${p.replace(/'/g, "\\'")}'`).join(',');
                        const overallOsaQuery = `
                            WITH latest_date AS (
                                SELECT MAX(DATE) AS d
                                FROM \`${dbName}\`.rb_pdp_olap
                                WHERE DATE IS NOT NULL AND Comp_flag = 0 ${pdpFilterClause}
                            )
                            SELECT
                                Platform,
                                round(
                                    sum(ifNull(toFloat64OrZero(toString(neno_osa)), 0)) /
                                    nullIf(sum(ifNull(toFloat64OrZero(toString(deno_osa)), 0)), 0) * 100,
                                1) AS overall_osa
                            FROM \`${dbName}\`.rb_pdp_olap
                            WHERE DATE = (SELECT d FROM latest_date)
                              AND Comp_flag = 0
                              AND Platform IN (${platListStr})
                              ${pdpFilterClause}
                            GROUP BY Platform
                        `;
                        let overallOsaMap = {};
                        try {
                            const overallRows = await queryAdminDB(overallOsaQuery);
                            overallRows.forEach(r => {
                                overallOsaMap[r.Platform] = parseFloat(r.overall_osa || 0).toFixed(1) + '%';
                            });
                        } catch (osaErr) {
                            console.warn(`[AlertCron] Overall OSA query failed for ${dbName}:`, osaErr.message);
                        }
                        // ─────────────────────────────────────────────────────

                        dynamicEmailData = platforms.map(plat => {
                            const platDrops = drops.filter(d => d.Platform === plat);
                            return {
                                platformName: plat,
                                overallOsa: overallOsaMap[plat] || null,
                                headers: ['City', 'Yesterday OSA', 'Day Before Yesterday OSA', 'Delta'],
                                rows: platDrops.map(d => [
                                    d.city || 'Unknown',
                                    parseFloat(d.osa_yesterday || 0).toFixed(2) + '%',
                                    parseFloat(d.osa_db_yesterday || 0).toFixed(2) + '%',
                                    parseFloat(d.delta || 0).toFixed(2) + '%'
                                ]),
                                rawDrops: platDrops
                            };
                        });
                    }
                }
                // Rule 7: Low Offtake – Product Level | vs L30 Days AVG
                else if (alertType === 'low_offtake_product') {
                    isDynamicAlert = true;
                    const sqlOp = alert.conditional_operator === 'lt' ? '<' :
                        alert.conditional_operator === 'lte' ? '<=' :
                            alert.conditional_operator === 'gt' ? '>' :
                                alert.conditional_operator === 'gte' ? '>=' : '=';

                    const dropQuery = `
                        WITH 
                            current_date_cte AS (
                                SELECT MAX(DATE) AS current_date
                                FROM \`${dbName}\`.rb_pdp_olap
                                WHERE DATE IS NOT NULL AND Comp_flag = 0 ${pdpFilterClause}
                            ),
                            daily_offtake AS (
                                SELECT
                                    Platform, Brand, Product as sku, Web_Pid, DATE,
                                    SUM(ifNull(toFloat64OrZero(toString(Qty_Sold)), 0) * ifNull(toFloat64OrZero(toString(Selling_Price)), 0)) AS Daily_Offtake
                                FROM \`${dbName}\`.rb_pdp_olap
                                WHERE DATE >= subtractDays((SELECT current_date FROM current_date_cte), 30)
                                  AND DATE <= (SELECT current_date FROM current_date_cte)
                                  AND Comp_flag = 0
                                  ${pdpFilterClause}
                                  AND Product IS NOT NULL AND lower(Product) NOT IN ('other', 'others', 'null', 'undefined', '')
                                GROUP BY Platform, Brand, sku, Web_Pid, DATE
                            ),
                            product_metrics AS (
                                SELECT
                                    Platform, Brand, sku, Web_Pid,

                                    MAX(
                                        CASE
                                            WHEN DATE = (SELECT current_date FROM current_date_cte)
                                            THEN Daily_Offtake
                                        END
                                    ) AS current_offtake,

                                    AVG(
                                        CASE
                                            WHEN DATE < (SELECT current_date FROM current_date_cte)
                                            THEN Daily_Offtake
                                        END
                                    ) AS l30_avg_offtake

                                FROM daily_offtake
                                GROUP BY Platform, Brand, sku, Web_Pid
                            )
                        SELECT
                            Platform, Brand, sku, Web_Pid,
                            current_offtake,
                            l30_avg_offtake,
                            
                            ROUND(
                                (
                                    (current_offtake - l30_avg_offtake)
                                    / NULLIF(l30_avg_offtake, 0)
                                ) * 100,
                                2
                            ) AS delta,
                            
                            ROUND(
                                (
                                    (l30_avg_offtake - current_offtake)
                                    / NULLIF(l30_avg_offtake, 0)
                                ) * 100,
                                2
                            ) AS drop_percent

                        FROM product_metrics
                        WHERE current_offtake IS NOT NULL
                          AND l30_avg_offtake IS NOT NULL
                          AND l30_avg_offtake > 0
                          AND ROUND(((l30_avg_offtake - current_offtake) / NULLIF(l30_avg_offtake, 0)) * 100, 2) ${sqlOp} ${threshold}
                        ORDER BY delta ASC
                        LIMIT 10 BY Platform
                    `;
                    const drops = await queryAdminDB(dropQuery);

                    isTriggered = drops.length > 0;

                    metricDetails = {
                        ruleType: 'Low Offtake – Product Level | vs L30 Days AVG',
                        calculatedOSA: 'N/A', // Not used for this dynamic alert
                        conditionText: `Current Offtake Drop > ${threshold}% vs L30 Avg`,
                    };

                    if (isTriggered) {
                        const platforms = [...new Set(drops.map(d => d.Platform))];

                        // Overall Offtake query for the platform
                        const platListStr = platforms.map(p => `'${p.replace(/'/g, "\\'")}'`).join(',');
                        const overallQuery = `
                            WITH current_date_cte AS (
                                SELECT MAX(DATE) AS max_date
                                FROM \`${dbName}\`.rb_pdp_olap
                                WHERE DATE IS NOT NULL AND Comp_flag = 0 ${pdpFilterClause}
                            )
                            SELECT
                                Platform,
                                sum(ifNull(toFloat64OrZero(toString(Qty_Sold)), 0) * ifNull(toFloat64OrZero(toString(Selling_Price)), 0)) AS overall_offtake
                            FROM \`${dbName}\`.rb_pdp_olap
                            WHERE DATE = (SELECT max_date FROM current_date_cte)
                              AND Comp_flag = 0
                              AND Platform IN (${platListStr})
                              ${pdpFilterClause}
                            GROUP BY Platform
                        `;
                        let overallOsaMap = {};
                        try {
                            const overallRows = await queryAdminDB(overallQuery);
                            overallRows.forEach(r => {
                                overallOsaMap[r.Platform] = `₹${parseFloat(r.overall_offtake || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
                            });
                        } catch (err) {
                            console.warn(`[AlertCron] Overall Offtake query failed for ${dbName}:`, err.message);
                        }

                        dynamicEmailData = platforms.map(plat => {
                            const platDrops = drops.filter(d => d.Platform === plat);
                            return {
                                platformName: plat,
                                overallOsa: overallOsaMap[plat] || null,
                                overallLabel: 'Overall Offtake',
                                headers: ['Product', 'Current Offtake', 'L30 Avg Offtake', 'Delta'],
                                rows: platDrops.map(d => [
                                    d.sku || 'Unknown',
                                    `₹${parseFloat(d.current_offtake || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`,
                                    `₹${parseFloat(d.l30_avg_offtake || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`,
                                    parseFloat(d.delta || 0).toFixed(2) + '%'
                                ]),
                                rawDrops: platDrops
                            };
                        });
                    }
                }
                // Rule 8: WhatsApp Tests 2-4
                else if (alertType.startsWith('whatsapp_test')) {
                    isTriggered = true;
                    isDynamicAlert = false;
                    metricDetails = {
                        ruleType: 'WhatsApp Test',
                        calculatedOSA: 'N/A',
                        conditionText: 'Manual / Scheduled WhatsApp Test Trigger',
                    };
                }
                // Rule 9: NPD Alert (Pareto Status) — Prestige Only (rb_review_olap / rb_reviews_olap rating column)
                else if (alertType === 'npd_pareto_rating_alert') {
                    if (!dbName || !dbName.toLowerCase().includes('prestige')) {
                        console.log(`[AlertCron] Rule "${alert.alert_name}" (npd_pareto_rating_alert) is restricted to Prestige only. Skipping for ${dbName}.`);
                        continue;
                    }

                    isDynamicAlert = true;
                    const ratingThreshold = parseFloat(alert.threshold_value) > 0 ? parseFloat(alert.threshold_value) : 3.5;

                    // Resolve review table dynamically: check rb_review_olap first, fallback to rb_reviews_olap
                    let reviewTable = 'rb_review_olap';
                    try {
                        const chkRev = await queryAdminDB(`EXISTS TABLE \`${dbName}\`.rb_review_olap`);
                        const hasReview = chkRev?.[0]?.result == 1;
                        if (!hasReview) {
                            const chkRevs = await queryAdminDB(`EXISTS TABLE \`${dbName}\`.rb_reviews_olap`);
                            if (chkRevs?.[0]?.result == 1) {
                                reviewTable = 'rb_reviews_olap';
                            }
                        }
                    } catch (_) {
                        reviewTable = 'rb_reviews_olap';
                    }

                    // Check optional pareto lookup tables (pareto_webpid_map_3011 & products)
                    let hasParetoMap = false;
                    let hasProducts = false;
                    try {
                        const [chkMap, chkProd] = await Promise.all([
                            queryAdminDB(`EXISTS TABLE \`${dbName}\`.pareto_webpid_map_3011`),
                            queryAdminDB(`EXISTS TABLE \`${dbName}\`.products`)
                        ]);
                        hasParetoMap = chkMap?.[0]?.result == 1;
                        hasProducts = chkProd?.[0]?.result == 1;
                    } catch (_) {}

                    const revConds = [];
                    if (Array.isArray(alert.platforms) && alert.platforms.length > 0) {
                        const filteredPlats = alert.platforms.filter(p => p && p !== 'All Platforms');
                        if (filteredPlats.length > 0) {
                            revConds.push(`lower(r.platform) IN (${filteredPlats.map(p => `'${p.trim().toLowerCase().replace(/'/g, "\\'")}'`).join(',')})`);
                        }
                    }
                    if (Array.isArray(alert.brands) && alert.brands.length > 0) {
                        const filteredBrands = alert.brands.filter(b => b && b !== 'All Brands');
                        if (filteredBrands.length > 0) {
                            revConds.push(`lower(r.brand) IN (${filteredBrands.map(b => `'${b.trim().toLowerCase().replace(/'/g, "\\'")}'`).join(',')})`);
                        }
                    }
                    const revFilterClause = revConds.length > 0 ? ' AND ' + revConds.join(' AND ') : '';
                    const pmPlatFilterClause = revConds.length > 0 ? ' AND ' + revConds.map(c => c.replace(/r\./g, '')).join(' AND ') : '';

                    const paretoCoalesceParts = [`nullIf(trim(r.pareto_status), '')`];
                    let paretoJoinClause = '';
                    if (hasParetoMap) {
                        paretoJoinClause += ` ANY LEFT JOIN \`${dbName}\`.pareto_webpid_map_3011 mp ON r.web_pid = mp.web_pid`;
                        paretoCoalesceParts.push(`nullIf(trim(mp.pareto_status), '')`);
                    }
                    if (hasProducts) {
                        paretoJoinClause += ` LEFT JOIN (SELECT product_external_id, pareto_status FROM \`${dbName}\`.products WHERE pareto_status IS NOT NULL AND trim(pareto_status) != '' LIMIT 1 BY product_external_id) pr ON r.web_pid = pr.product_external_id`;
                        paretoCoalesceParts.push(`nullIf(trim(pr.pareto_status), '')`);
                    }
                    paretoCoalesceParts.push(`'Non-Pareto'`);
                    const resolvedParetoExpr = `coalesce(${paretoCoalesceParts.join(', ')})`;

                    const ratingQuery = `
                        WITH plat_max AS (
                            SELECT
                                lower(platform) AS plat_key,
                                max(toDate(review_date)) AS max_d
                            FROM \`${dbName}\`.\`${reviewTable}\`
                            WHERE review_date IS NOT NULL
                              AND toDate(review_date) > '2000-01-01'
                              AND coalesce(is_competitor, 0) = 0
                              AND rating IS NOT NULL
                              ${pmPlatFilterClause}
                            GROUP BY plat_key
                        ),
                        sku_weekly AS (
                            SELECT
                                r.platform AS platform,
                                r.web_pid AS web_pid,
                                any(r.product_name) AS product_name,
                                any(r.brand) AS brand,
                                any(${resolvedParetoExpr}) AS pareto_status,
                                pm.max_d AS cw_end,
                                pm.max_d - 6 AS cw_start,
                                pm.max_d - 7 AS pw_end,
                                pm.max_d - 13 AS pw_start,
                                countIf(toDate(r.review_date) >= pm.max_d - 6 AND toDate(r.review_date) <= pm.max_d) AS cw_cnt,
                                countIf(toDate(r.review_date) >= pm.max_d - 13 AND toDate(r.review_date) <= pm.max_d - 7) AS pw_cnt,
                                round(avgIf(toFloat64OrZero(toString(r.rating)), toDate(r.review_date) >= pm.max_d - 6 AND toDate(r.review_date) <= pm.max_d), 2) AS cw_rating,
                                round(avgIf(toFloat64OrZero(toString(r.rating)), toDate(r.review_date) >= pm.max_d - 13 AND toDate(r.review_date) <= pm.max_d - 7), 2) AS pw_rating
                            FROM \`${dbName}\`.\`${reviewTable}\` r
                            INNER JOIN plat_max pm ON lower(r.platform) = pm.plat_key
                            ${paretoJoinClause}
                            WHERE coalesce(r.is_competitor, 0) = 0
                              AND r.rating IS NOT NULL
                              AND r.review_date IS NOT NULL
                              AND toDate(r.review_date) >= pm.max_d - 13
                              ${revFilterClause}
                            GROUP BY r.platform, r.web_pid, pm.max_d
                        )
                        SELECT
                            platform,
                            web_pid,
                            product_name,
                            brand,
                            pareto_status,
                            toString(cw_start) AS cw_start,
                            toString(cw_end) AS cw_end,
                            toString(pw_start) AS pw_start,
                            toString(pw_end) AS pw_end,
                            cw_cnt,
                            pw_cnt,
                            cw_rating,
                            pw_rating,
                            if(pw_cnt > 0, round(cw_rating - pw_rating, 2), NULL) AS delta
                        FROM sku_weekly
                        WHERE (cw_cnt > 0 AND cw_rating < ${ratingThreshold})
                           OR (cw_cnt > 0 AND pw_cnt > 0 AND cw_rating < pw_rating)
                        ORDER BY
                            CASE
                                WHEN pareto_status = 'NPD' THEN 1
                                WHEN pareto_status = 'Pareto' THEN 2
                                ELSE 3
                            END ASC,
                            cw_rating ASC
                    `;

                    const aggRatingQuery = `
                        WITH plat_max AS (
                            SELECT
                                lower(platform) AS plat_key,
                                max(toDate(review_date)) AS max_d
                            FROM \`${dbName}\`.\`${reviewTable}\`
                            WHERE review_date IS NOT NULL
                              AND toDate(review_date) > '2000-01-01'
                              AND coalesce(is_competitor, 0) = 0
                              AND rating IS NOT NULL
                              ${pmPlatFilterClause}
                            GROUP BY plat_key
                        )
                        SELECT
                            round(avgIf(toFloat64OrZero(toString(r.rating)), toDate(r.review_date) >= pm.max_d - 6 AND toDate(r.review_date) <= pm.max_d), 2) AS overall_cw_rating,
                            round(avgIf(toFloat64OrZero(toString(r.rating)), toDate(r.review_date) >= pm.max_d - 13 AND toDate(r.review_date) <= pm.max_d - 7), 2) AS overall_pw_rating,
                            toString(min(pm.max_d - 6)) AS min_cw_start,
                            toString(max(pm.max_d)) AS max_cw_end,
                            toString(min(pm.max_d - 13)) AS min_pw_start,
                            toString(max(pm.max_d - 7)) AS max_pw_end
                        FROM \`${dbName}\`.\`${reviewTable}\` r
                        INNER JOIN plat_max pm ON lower(r.platform) = pm.plat_key
                        WHERE coalesce(r.is_competitor, 0) = 0
                          AND r.rating IS NOT NULL
                          AND r.review_date IS NOT NULL
                          AND toDate(r.review_date) >= pm.max_d - 13
                          ${revFilterClause}
                    `;

                    const [ratingRows, aggRows] = await Promise.all([
                        queryAdminDB(ratingQuery),
                        queryAdminDB(aggRatingQuery)
                    ]);

                    isTriggered = ratingRows.length > 0;

                    const overallCwRating = parseFloat(aggRows[0]?.overall_cw_rating) || 0;
                    const overallPwRating = parseFloat(aggRows[0]?.overall_pw_rating) || 0;
                    const aggDelta = overallPwRating > 0 ? (overallCwRating - overallPwRating) : 0;

                    const paretoSortRank = (st) => {
                        const s = String(st || '').toLowerCase();
                        if (s === 'npd') return 1;
                        if (s === 'pareto') return 2;
                        return 3;
                    };

                    const platLabel = getPlatformLabel(alert.platforms);
                    const platPrefix = platLabel ? `${platLabel} ` : '';

                    metricDetails = {
                        ruleType: 'NPD Alert (Pareto Status)',
                        calculatedOSA: `${overallCwRating.toFixed(2)} ★`,
                        aggDelta: `${aggDelta >= 0 ? '+' : ''}${aggDelta.toFixed(2)} ★`,
                        thresholdDisplay: `${ratingThreshold} ★`,
                        comparisonLabel: 'Bi-Monthly Rating Snapshot (rb_review_olap)',
                        conditionText: `${platPrefix}Rating < ${ratingThreshold} or dropped vs Previous Week (${ratingRows.length} SKU alerts)`,
                        customDateRange: {
                            cwStart: aggRows[0]?.min_cw_start || '',
                            cwEnd: aggRows[0]?.max_cw_end || '',
                            pwStart: aggRows[0]?.min_pw_start || '',
                            pwEnd: aggRows[0]?.max_pw_end || ''
                        }
                    };

                    if (isTriggered) {
                        const platforms = [...new Set(ratingRows.map(r => r.platform).filter(Boolean))];
                        dynamicEmailData = platforms.map(plat => {
                            const platRows = ratingRows.filter(r => r.platform === plat);

                            const lowRatingItems = platRows
                                .filter(r => Number(r.cw_cnt) > 0 && parseFloat(r.cw_rating) < ratingThreshold)
                                .sort((a, b) => {
                                    const rankDiff = paretoSortRank(a.pareto_status) - paretoSortRank(b.pareto_status);
                                    if (rankDiff !== 0) return rankDiff;
                                    return parseFloat(a.cw_rating) - parseFloat(b.cw_rating);
                                })
                                .slice(0, 25);

                            const droppedItems = platRows
                                .filter(r => Number(r.cw_cnt) > 0 && Number(r.pw_cnt) > 0 && parseFloat(r.cw_rating) < parseFloat(r.pw_rating))
                                .sort((a, b) => {
                                    const rankDiff = paretoSortRank(a.pareto_status) - paretoSortRank(b.pareto_status);
                                    if (rankDiff !== 0) return rankDiff;
                                    return parseFloat(a.delta) - parseFloat(b.delta);
                                })
                                .slice(0, 25);

                            const tables = [];
                            if (lowRatingItems.length > 0) {
                                tables.push({
                                    tableName: `Ratings Below ${ratingThreshold} (Current Week)`,
                                    headers: ['Product Name', 'Web PID', 'Pareto Status', 'CW Rating', 'PW Rating', 'Delta', 'Reviews (CW)'],
                                    rows: lowRatingItems.map(item => [
                                        item.product_name || 'Unknown',
                                        item.web_pid || '-',
                                        item.pareto_status || 'Non-Pareto',
                                        item.cw_rating != null ? `${parseFloat(item.cw_rating).toFixed(2)}` : 'N/A',
                                        (Number(item.pw_cnt) > 0 && item.pw_rating != null) ? `${parseFloat(item.pw_rating).toFixed(2)}` : 'N/A',
                                        (item.delta !== null && item.delta !== undefined) ? `${parseFloat(item.delta) >= 0 ? '+' : ''}${parseFloat(item.delta).toFixed(2)}` : 'N/A',
                                        String(item.cw_cnt || 0)
                                    ])
                                });
                            }

                            if (droppedItems.length > 0) {
                                tables.push({
                                    tableName: 'Rating Dropped (Current Week vs Previous Week)',
                                    headers: ['Product Name', 'Web PID', 'Pareto Status', 'CW Rating', 'PW Rating', 'Delta', 'Reviews (CW/PW)'],
                                    rows: droppedItems.map(item => [
                                        item.product_name || 'Unknown',
                                        item.web_pid || '-',
                                        item.pareto_status || 'Non-Pareto',
                                        item.cw_rating != null ? `${parseFloat(item.cw_rating).toFixed(2)}` : 'N/A',
                                        item.pw_rating != null ? `${parseFloat(item.pw_rating).toFixed(2)}` : 'N/A',
                                        item.delta != null ? `${parseFloat(item.delta) >= 0 ? '+' : ''}${parseFloat(item.delta).toFixed(2)}` : 'N/A',
                                        `${item.cw_cnt || 0} / ${item.pw_cnt || 0}`
                                    ])
                                });
                            }

                            return {
                                platformName: plat,
                                tables
                            };
                        }).filter(p => p.tables && p.tables.length > 0);

                        if (dynamicEmailData.length === 0) {
                            isTriggered = false;
                        }
                    }
                }
                // Fallback default (OSA Check)
                else {
                    const pdpQuery = `
                        SELECT 
                            sum(ifNull(toFloat64OrZero(toString(neno_osa)), 0)) as neno,
                            sum(ifNull(toFloat64OrZero(toString(deno_osa)), 0)) as deno
                        FROM \`${dbName}\`.rb_pdp_olap
                        WHERE DATE = (SELECT MAX(DATE) FROM \`${dbName}\`.rb_pdp_olap WHERE DATE IS NOT NULL ${pdpFilterClause})
                        ${pdpFilterClause}
                    `;
                    const pdpStats = await queryAdminDB(pdpQuery);
                    const neno = parseFloat(pdpStats[0]?.neno) || 0;
                    const deno = parseFloat(pdpStats[0]?.deno) || 0;
                    const osa = deno > 0 ? (neno / deno) * 100 : 100;

                    isTriggered = evalCondition(osa, alert.conditional_operator, threshold);
                    const platLabel = getPlatformLabel(alert.platforms);
                    const platPrefix = platLabel ? `${platLabel} ` : '';
                    const opSym = formatOperatorSymbol(alert.conditional_operator);

                    metricDetails = {
                        ruleType: alert.alert_name || 'Custom Alert',
                        calculatedOSA: `${osa.toFixed(2)}%`,
                        conditionText: `${platPrefix}OSA (${osa.toFixed(2)}%) ${opSym} ${threshold}%`,
                    };
                }

                if (isTriggered) {
                    console.log(`[AlertCron] 🚨 Rule TRIGGERED for "${alert.alert_name}" on ${dbName} [Condition: ${metricDetails.conditionText}]`);

                    // ── Fetch enriched data for the dynamic sales_enablement template ──
                    const logoUrl = logoMap.get(alert.db_id) || '';
                    const companyDisplayName = dbName ? (dbName.charAt(0).toUpperCase() + dbName.slice(1)) : 'Company';
                    const latestDateStr = await getLatestDataDate(dbName);
                    const dateRanges = computeDateRanges(alert.benchmark_period, latestDateStr);
                    console.log(`[AlertCron] Date ranges for "${alert.alert_name}": latestDate=${latestDateStr}, benchmark="${alert.benchmark_period}", current=${dateRanges.currentStart} to ${dateRanges.currentEnd}, prev=${dateRanges.prevStart} to ${dateRanges.prevEnd}`);
                    const alertOpSym = formatOperatorSymbol(alert.conditional_operator);

                    // Determine which platforms to iterate over
                    const alertPlatforms = (Array.isArray(alert.platforms) && alert.platforms.length > 0)
                        ? alert.platforms.filter(p => p && p !== 'All Platforms')
                        : [];

                    // Fetch aggregate OSA & platform data only for non-dynamic OSA rules
                    let aggregateOsa = { currentOsa: 0, previousOsa: 0, delta: 0 };
                    const platformData = [];
                    if (!isDynamicAlert) {
                        try {
                            aggregateOsa = await getAggregateOsa(
                                dbName, alert.platforms, alert.brands,
                                dateRanges.currentStart, dateRanges.currentEnd,
                                dateRanges.prevStart, dateRanges.prevEnd
                            );
                        } catch (aggErr) {
                            console.warn(`[AlertCron] Could not fetch aggregate OSA for "${alert.alert_name}":`, aggErr.message);
                        }

                        // Fetch per-platform brand OSA + impacted SKUs
                        for (const plat of (alertPlatforms.length > 0 ? alertPlatforms : [''])) {
                            let brands = [];
                            let skus = [];
                            try {
                                if (plat) {
                                    brands = await getBrandOsaByPlatform(
                                        dbName, plat, alert.brands,
                                        dateRanges.currentStart, dateRanges.currentEnd,
                                        dateRanges.prevStart, dateRanges.prevEnd,
                                        alert.threshold_value
                                    );
                                    skus = await getImpactedSkus(
                                        dbName, plat, alert.brands,
                                        dateRanges.currentStart, dateRanges.currentEnd,
                                        dateRanges.prevStart, dateRanges.prevEnd,
                                        3,
                                        alert.threshold_value
                                    );
                                    console.log(`[AlertCron] ${plat}: ${brands.length} brands, ${skus.length} impacted SKUs returned (threshold=${alert.threshold_value})`);
                                }
                            } catch (pdErr) {
                                console.warn(`[AlertCron] Could not fetch platform data for ${plat} on ${dbName}:`, pdErr.message);
                            }
                            platformData.push({
                                platform: plat || 'All Platforms',
                                brands,
                                skus,
                            });
                        }
                    }

                    // 1. Email Alert Dispatch
                    if (sendEmail && sendEmail.includes('@')) {
                        const emailFreqCheck = shouldSendBasedOnFrequency(alert.last_email_sent, alert.alert_frequency);
                        if (emailFreqCheck.allowed) {
                            console.log(`[AlertCron] Email frequency check passed (${emailFreqCheck.reason})! Checking impacted SKUs before sending email to ${sendEmail}...`);

                            const totalImpactedSkus = platformData.reduce((sum, pd) => sum + (pd.skus ? pd.skus.length : 0), 0);

                            if (totalImpactedSkus > 0 || isDynamicAlert) {
                                let emailHtml = '';
                                if (isDynamicAlert && !isTriggered) {
                                    console.log(`[AlertCron] Dynamic alert "${alert.alert_name}" not triggered (no data crossed threshold). Skipping email and not updating last_email_sent.`);
                                    continue;
                                }

                                let finalDynamicEmailData = [];
                                if (isDynamicAlert) {
                                    finalDynamicEmailData = Array.isArray(dynamicEmailData) ? dynamicEmailData : (dynamicEmailData ? [dynamicEmailData] : []);
                                } else {
                                    finalDynamicEmailData = platformData.map(p => {
                                        const tables = [];
                                        if (p.brands && p.brands.length > 0) {
                                            tables.push({
                                                tableName: 'Impacted Brands',
                                                headers: ['Brand', 'Current OSA'],
                                                rows: p.brands.map(b => [b.brand || 'Unknown', `${b.currentOsa}%`])
                                            });
                                        }
                                        if (p.skus && p.skus.length > 0) {
                                            tables.push({
                                                tableName: 'Impacted SKUs',
                                                headers: ['SKU', 'Brand', 'Current OSA'],
                                                rows: p.skus.map(s => [s.sku_name || s.sku || 'Unknown', s.brand || 'Unknown', `${s.currentOsa}%`])
                                            });
                                        }
                                        return {
                                            platformName: p.platform,
                                            tables
                                        };
                                    });
                                }

                                let finalCwStart = dateRanges.currentStart;
                                let finalCwEnd = dateRanges.currentEnd;
                                let finalL4wStart = dateRanges.prevStart;
                                let finalL4wEnd = dateRanges.prevEnd;

                                if (metricDetails.customDateRange && metricDetails.customDateRange.cwStart) {
                                    finalCwStart = metricDetails.customDateRange.cwStart;
                                    finalCwEnd = metricDetails.customDateRange.cwEnd;
                                    finalL4wStart = metricDetails.customDateRange.pwStart;
                                    finalL4wEnd = metricDetails.customDateRange.pwEnd;
                                } else if (isDynamicAlert) {
                                    const platForDate = alertPlatforms.length > 0 ? alertPlatforms[0] : '';
                                    const tableName = alert.alert_type === 'keyword_delta_sos' ? 'rb_kw_olap' : 'rb_pdp_olap';
                                    const isRolling = alert.alert_type.endsWith('_weekly');
                                    const cwDateRange = await getCWDateRange(dbName, platForDate, tableName, isRolling);
                                    if (cwDateRange && cwDateRange.cwStart) {
                                        finalCwStart = cwDateRange.cwStart;
                                        finalCwEnd = cwDateRange.cwEnd;
                                        finalL4wStart = cwDateRange.l4wStart;
                                        finalL4wEnd = cwDateRange.l4wEnd;
                                    }
                                }

                                emailHtml = generateDynamicAlertEmailHtml({
                                    logoUrl,
                                    companyName: companyDisplayName,
                                    istNow,
                                    alertName: alert.alert_name || (isDynamicAlert ? metricDetails.ruleType : 'Low OSA Alert'),
                                    severityLevel: alert.severity_level || 'Warning',
                                    currentMetricValue: isDynamicAlert ? metricDetails.calculatedOSA : (aggregateOsa.currentOsa ? `${aggregateOsa.currentOsa}%` : 'N/A'),
                                    metricDelta: isDynamicAlert ? (metricDetails.aggDelta !== undefined ? metricDetails.aggDelta : aggregateOsa.delta) : aggregateOsa.delta,
                                    operator: isDynamicAlert ? (formatOperatorSymbol(alert.conditional_operator) || '<=') : alertOpSym,
                                    threshold: metricDetails.thresholdDisplay || ((alert.alert_type && (alert.alert_type.includes('selling_price') || alert.alert_type.includes('price'))) ? ` ${currency}${threshold}` : threshold),
                                    platformData: finalDynamicEmailData,
                                    cwStart: finalCwStart,
                                    cwEnd: finalCwEnd,
                                    l4wStart: finalL4wStart,
                                    l4wEnd: finalL4wEnd,
                                    isDynamicAlert: isDynamicAlert,
                                    comparisonLabel: metricDetails.comparisonLabel || '',
                                });

                                const fromEmail = process.env.SMTP_USER || process.env.ALERT_EMAIL || process.env.Alert_email || 'business@trailytics.com';
                                try {
                                    const sent = await sendAlertEmailToRecipients(transporter, {
                                        fromEmail,
                                        fromName: 'Trailytics Alerts',
                                        recipientEmailsStr: sendEmail,
                                        subject: `🚨 ALERT TRIGGERED: ${alert.alert_name} [${new Date().toLocaleTimeString()}]`,
                                        text: alertType === 'npd_pareto_rating_alert'
                                            ? `Hi,\n\nYour bi-monthly NPD Alert (Pareto Status) report for ${companyDisplayName} is ready.\n\nAlert: ${alert.alert_name}\nDatabase: ${dbName}\nSeverity: ${alert.severity_level || 'High / Warning'}\nPlatforms: ${alert.platforms.join(', ') || 'All'}\nCondition: ${metricDetails.conditionText}\nCurrent Avg Rating: ${metricDetails.calculatedOSA}\n\nBest regards,\nTrailytics Team`
                                            : `Hi,\n\nAn intelligent alert rule has been triggered for your dashboard.\n\nAlert: ${alert.alert_name}\nDatabase: ${dbName}\nSeverity: ${alert.severity_level || 'Warning'}\nPlatforms: ${alert.platforms.join(', ') || 'All'}\nBrands: ${alert.brands.join(', ') || 'All'}\nCondition: ${metricDetails.conditionText}\nCurrent OSA: ${aggregateOsa.currentOsa}%\nPrevious OSA: ${aggregateOsa.previousOsa}%\n\nBest regards,\nTrailytics Team`,
                                        html: emailHtml,
                                    });

                                    if (sent) {
                                        // Update last_email_sent timestamp in ClickHouse
                                        const updateQuery = `
                                            ALTER TABLE admin_master.tb_alert 
                                            UPDATE last_email_sent = parseDateTimeBestEffort('${istNow}') 
                                            WHERE id = toUUID('${alert.id}')
                                        `;
                                        await queryAdminDB(updateQuery);
                                        console.log(`[AlertCron] Saved current IST date & time to last_email_sent for alert "${alert.alert_name}" (${alert.id}): ${istNow} IST`);
                                    }
                                } catch (sendErr) {
                                    console.error(`[AlertCron] Failed to send email to ${sendEmail}:`, sendErr.message);
                                }
                            } else {
                                console.log(`[AlertCron] No impacted SKUs found. Skipping email sending and not updating last_email_sent.`);
                            }
                        } else {
                            console.log(`[AlertCron] Email skipped for "${alert.alert_name}": ${emailFreqCheck.reason}`);
                        }
                    }

                    // 2. WhatsApp Alert Dispatch (skip for email-only NPD Pareto alert unless explicit whatsappNo provided)
                    const targetWhatsappNo = (whatsappNo || (alertType === 'npd_pareto_rating_alert' ? '' : (process.env.Whatsapp_Number || process.env.WHATSAPP_NUMBER || '8766258384'))).trim();
                    if (targetWhatsappNo) {
                        const whatsappFreqCheck = shouldSendBasedOnFrequency(alert.last_whatsapp_msg_sent, alert.alert_frequency);
                        if (whatsappFreqCheck.allowed) {
                            console.log(`[AlertCron] WhatsApp frequency check passed (${whatsappFreqCheck.reason})! Dispatching WhatsApp alert to ${targetWhatsappNo}...`);

                            const recipientName = 'there';

                            // ── Build structured AlertEntry[] for Template A {{3}} ──────────────
                            // Production-confirmed: \r renders as a line break on WhatsApp clients.
                            // buildAlertBodyParam() uses \r (via LS constant) as the separator.
                            // waAlerts carries structured data → buildAlertBodyParam() → {{3}}.
                            // waLines is only used for test_2/3/4 which have no structured data.
                            let waAlerts = null;   // AlertEntry[]  – used when available
                            let waLines = null;   // string        – legacy fallback

                            if (alertType === 'low_osa_product' || alertType === 'low_osa_city' || alertType === 'low_offtake_product' || alertType.startsWith('whatsapp_test')) {
                                if (alertType === 'low_osa_product') {
                                    // ── low_osa_product: structured AlertEntry[] with OSA metrics ──
                                    const opSym1 = formatOperatorSymbol(alert.conditional_operator);
                                    const thresholdStr1 = (alert.threshold_value !== undefined && alert.threshold_value !== null)
                                        ? `${opSym1} ${threshold}%`.trim()
                                        : null;

                                    if (Array.isArray(dynamicEmailData) && dynamicEmailData.length > 0) {
                                        waAlerts = dynamicEmailData.map((p) => {
                                            // Each SKU line: name | Curr: X% | Prev: Y% | Δ: Z%
                                            const skuLines = Array.isArray(p.rawDrops)
                                                ? p.rawDrops.slice(0, 5).map(d => {
                                                    const name = (d.sku || 'Unknown').trim();
                                                    const curr = parseFloat(d.osa_yesterday || 0).toFixed(1);
                                                    const prev = parseFloat(d.osa_db_yesterday || 0).toFixed(1);
                                                    const delta = parseFloat(d.delta || 0);
                                                    const absDelta = Math.abs(delta).toFixed(1);
                                                    const trend = delta < 0 ? '🔻' : '🔺';
                                                    // \r inside the string is preserved by sanitizeSegment and
                                                    // renders as a real line break on WhatsApp clients.
                                                    return `${name}\r  OSA dropped from ${prev}% to ${curr}% (${trend} ${absDelta}%)`;
                                                })
                                                : [];
                                            return {
                                                title: alert.alert_name || 'Alert',
                                                platform: p.platformName || null,
                                                threshold: thresholdStr1 || null,
                                                overallOsa: p.overallOsa || null,
                                                skus: skuLines,
                                            };
                                        });
                                    } else {
                                        waAlerts = [{
                                            title: alert.alert_name || 'Alert',
                                            platform: null,
                                            threshold: thresholdStr1 || null,
                                            skus: [],
                                        }];
                                    }
                                } else if (alertType === 'low_osa_city') {
                                    const opSym1 = formatOperatorSymbol(alert.conditional_operator);
                                    const thresholdStr1 = (alert.threshold_value !== undefined && alert.threshold_value !== null)
                                        ? `${opSym1} ${threshold}%`.trim()
                                        : null;

                                    if (Array.isArray(dynamicEmailData) && dynamicEmailData.length > 0) {
                                        waAlerts = dynamicEmailData.map((p) => {
                                            const cityLines = Array.isArray(p.rawDrops)
                                                ? p.rawDrops.slice(0, 5).map(d => {
                                                    const name = (d.city || 'Unknown').trim();
                                                    const curr = parseFloat(d.osa_yesterday || 0).toFixed(1);
                                                    const prev = parseFloat(d.osa_db_yesterday || 0).toFixed(1);
                                                    const delta = parseFloat(d.delta || 0);
                                                    const absDelta = Math.abs(delta).toFixed(1);
                                                    const trend = delta < 0 ? '🔻' : '🔺';
                                                    return `${name}\r  OSA dropped from ${prev}% to ${curr}% (${trend} ${absDelta}%)`;
                                                })
                                                : [];
                                            return {
                                                title: alert.alert_name || 'Alert',
                                                platform: p.platformName || null,
                                                threshold: thresholdStr1 || null,
                                                overallOsa: p.overallOsa || null,
                                                impactedItemName: 'City',
                                                skus: cityLines,
                                            };
                                        });
                                    } else {
                                        waAlerts = [{
                                            title: alert.alert_name || 'Alert',
                                            platform: null,
                                            threshold: thresholdStr1 || null,
                                            impactedItemName: 'City',
                                            skus: [],
                                        }];
                                    }
                                } else if (alertType === 'low_offtake_product') {
                                    const opSym1 = formatOperatorSymbol(alert.conditional_operator);
                                    const thresholdStr1 = (alert.threshold_value !== undefined && alert.threshold_value !== null)
                                        ? `${opSym1} ${threshold}%`.trim()
                                        : null;

                                    if (Array.isArray(dynamicEmailData) && dynamicEmailData.length > 0) {
                                        waAlerts = dynamicEmailData.map((p) => {
                                            const offtakeLines = Array.isArray(p.rawDrops)
                                                ? p.rawDrops.slice(0, 5).map(d => {
                                                    const name = (d.sku || 'Unknown').trim();
                                                    const curr = `₹${parseFloat(d.current_offtake || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
                                                    const prev = `₹${parseFloat(d.l30_avg_offtake || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
                                                    const delta = parseFloat(d.delta || 0);
                                                    const absDelta = Math.abs(delta).toFixed(1);
                                                    const trend = delta < 0 ? '🔻' : '🔺';
                                                    return `${name}\r  Offtake dropped from ${prev} to ${curr} (${trend} ${absDelta}%)`;
                                                })
                                                : [];
                                            return {
                                                title: alert.alert_name || 'Alert',
                                                platform: p.platformName || null,
                                                threshold: thresholdStr1 || null,
                                                overallOsa: p.overallOsa || null,
                                                overallLabel: 'Overall Offtake',
                                                impactedItemName: 'Product',
                                                skus: offtakeLines,
                                            };
                                        });
                                    } else {
                                        waAlerts = [{
                                            title: alert.alert_name || 'Alert',
                                            platform: null,
                                            threshold: thresholdStr1 || null,
                                            overallLabel: 'Overall Offtake',
                                            impactedItemName: 'Product',
                                            skus: [],
                                        }];
                                    }
                                } else if (alertType === 'whatsapp_test_3') {
                                    waLines = `WhatsApp Test 3 (Template C) successful for ${companyDisplayName}! Placeholder data for Test 3.`;
                                } else if (alertType === 'whatsapp_test_4') {
                                    waLines = `WhatsApp Test 4 (Template D) successful for ${companyDisplayName}! Placeholder data for Test 4.`;
                                } else {
                                    waLines = `WhatsApp integration test successful for ${companyDisplayName}! Alert notification channel is working correctly.`;
                                }
                            } else {
                                // ── Production path: build structured AlertEntry[] ────────────
                                const opSym = formatOperatorSymbol(alert.conditional_operator);
                                const thresholdStr = (alert.threshold_value !== undefined && alert.threshold_value !== null)
                                    ? `${opSym} ${threshold}%`.trim()
                                    : null;

                                if (isDynamicAlert && Array.isArray(dynamicEmailData) && dynamicEmailData.length > 0) {
                                    waAlerts = dynamicEmailData.map((pd) => {
                                        const skuNames = Array.isArray(pd.rows)
                                            ? pd.rows.map(r => String(r[0] || 'Unknown')).slice(0, 5)
                                            : (Array.isArray(pd.rawDrops) ? pd.rawDrops.map(d => String(d.sku || 'Unknown')).slice(0, 5) : []);
                                        return {
                                            title: alert.alert_name || metricDetails.ruleType || 'Alert',
                                            platform: pd.platformName || pd.platform || null,
                                            threshold: thresholdStr || null,
                                            skus: skuNames,
                                        };
                                    });
                                } else if (platformData.length > 0) {
                                    waAlerts = platformData.map((pd) => {
                                        const skuNames = Array.isArray(pd.skus)
                                            ? pd.skus.map(s => s.skuName || s.sku_name || 'Unknown')
                                            : [];
                                        return {
                                            title: alert.alert_name || metricDetails.ruleType || 'Alert',
                                            platform: pd.platform || null,
                                            threshold: thresholdStr || null,
                                            skus: skuNames,
                                        };
                                    });
                                } else {
                                    waAlerts = [{
                                        title: alert.alert_name || metricDetails.ruleType || 'Alert',
                                        platform: null,
                                        threshold: thresholdStr || null,
                                        skus: [],
                                    }];
                                }
                            }

                            const components = buildAlertTemplateComponents({
                                recipientName,
                                clientName: companyDisplayName,
                                alerts: waAlerts,
                                lines: waLines,
                                dashboardPathParam: '',
                            });
                            const fullText = buildAlertFullText({
                                recipientName,
                                clientName: companyDisplayName,
                                alerts: waAlerts,
                                lines: waLines,
                            });

                            try {
                                await sendWhatsappMessage({
                                    to: targetWhatsappNo,
                                    components,
                                    text: fullText,
                                });

                                // Update last_whatsapp_msg_sent timestamp in ClickHouse
                                const updateWaQuery = `
                                    ALTER TABLE admin_master.tb_alert 
                                    UPDATE last_whatsapp_msg_sent = parseDateTimeBestEffort('${istNow}') 
                                    WHERE id = toUUID('${alert.id}')
                                `;
                                await queryAdminDB(updateWaQuery);
                                console.log(`[AlertCron] Saved current IST date & time to last_whatsapp_msg_sent for alert "${alert.alert_name}" (${alert.id}): ${istNow} IST`);
                            } catch (waErr) {
                                console.error(`[AlertCron] Failed to send WhatsApp message to ${targetWhatsappNo}:`, waErr.message);
                            }
                        } else {
                            console.log(`[AlertCron] WhatsApp skipped for "${alert.alert_name}": ${whatsappFreqCheck.reason}`);
                        }
                    }
                }
            } catch (queryErr) {
                console.error(`[AlertCron] Failed to run alert check for "${alert.alert_name}" on ${dbName}:`, queryErr.message);
            }
        }
    } catch (err) {
        console.error('[AlertCron] Error in scheduled email alerts job:', err.message);
    }
};

/**
 * Start the background interval task running every 1 minute
 */
export const initAlertCron = () => {
    const INTERVAL_MS = 30 * 60 * 1000;

    if (cronIntervalId) {
        clearInterval(cronIntervalId);
    }

    console.log(`[AlertCron] Initializing alert scheduler (runs every 30 minutes)`);

    cronIntervalId = setInterval(() => {
        runEmailAlertsJob().catch(err => {
            console.error('[AlertCron] Interval execution failed:', err.message);
        });
    }, INTERVAL_MS);

};

/**
 * Stop the background interval task
 */
export const stopAlertCron = () => {
    if (cronIntervalId) {
        clearInterval(cronIntervalId);
        cronIntervalId = null;
        console.log('[AlertCron] Alert scheduler stopped');
    }
};
