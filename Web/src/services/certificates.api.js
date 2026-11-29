import api, { publicApi } from './api-client.js';
import apiConfig from '../config/api.config.js';

/**
 * Participation certificates (docs/participation-certificates-plan.md).
 *
 * Public: plain links to the API, so a phone's own browser handles View
 * (inline PDF) and Download (attachment) — no blob tricks, which iPhone Safari
 * handles badly. Signed-in callers (coach, admin, super admin) fetch blobs
 * through the axios client so their session travels with the request.
 */

const base = () => String(apiConfig.getBaseUrl()).replace(/\/+$/, '');
const qs = (params = {}) => {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '');
  return entries.length ? `?${new URLSearchParams(entries).toString()}` : '';
};

export const publicCertificatesAPI = {
  competitions: () => publicApi.get('/public/certificates/competitions'),
  list: (params) => publicApi.get('/public/certificates/list', { params }),
  viewUrl: (issueId) => `${base()}/public/certificates/${issueId}/pdf`,
  downloadUrl: (issueId) => `${base()}/public/certificates/${issueId}/pdf?dl=1`,
  zipUrl: (params) => `${base()}/public/certificates/zip${qs(params)}`,
};

export const coachCertificatesAPI = {
  competitions: () => api.get('/coaches/certificates/competitions'),
  list: (params) => api.get('/coaches/certificates', { params }),
  pdf: (issueId, dl = false) => api.get(`/coaches/certificates/${issueId}/pdf`, { params: dl ? { dl: 1 } : {}, responseType: 'blob' }),
  zip: (params) => api.get('/coaches/certificates/zip', { params, responseType: 'blob' }),
};

/** Super Admin (`/superadmin`) or Admin (`/admin`). Templates exist only under /superadmin. */
export const createCertificatesAPI = (basePath) => ({
  // Template library (Super Admin)
  catalogue: () => api.get(`${basePath}/certificates/catalogue`),
  templates: () => api.get(`${basePath}/certificates/templates`),
  template: (id) => api.get(`${basePath}/certificates/templates/${id}`),
  templatePdf: (id) => api.get(`${basePath}/certificates/templates/${id}/pdf`, { responseType: 'arraybuffer' }),
  upload: (file, name) => api.post(`${basePath}/certificates/templates`, file, {
    params: { name: name || undefined, fileName: file.name },
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
    timeout: 120000,
  }),
  saveTemplate: (id, data) => api.put(`${basePath}/certificates/templates/${id}`, data),
  preview: (id, data) => api.post(`${basePath}/certificates/templates/${id}/preview`, data, { responseType: 'blob', timeout: 120000 }),
  verify: (id) => api.post(`${basePath}/certificates/templates/${id}/verify`),
  duplicate: (id) => api.post(`${basePath}/certificates/templates/${id}/duplicate`),
  archive: (id) => api.delete(`${basePath}/certificates/templates/${id}`),
  // Meets
  settings: (competitionId) => api.get(`${basePath}/certificates/meets/${competitionId}`),
  saveSettings: (competitionId, data) => api.put(`${basePath}/certificates/meets/${competitionId}`, data),
  issueNow: (competitionId) => api.post(`${basePath}/certificates/meets/${competitionId}/issue-now`),
  list: (competitionId, params) => api.get(`${basePath}/certificates/meets/${competitionId}/list`, { params }),
  zip: (competitionId, params) => api.get(`${basePath}/certificates/meets/${competitionId}/zip`, { params, responseType: 'blob', timeout: 300000 }),
  qr: (competitionId) => api.get(`${basePath}/certificates/meets/${competitionId}/qr.png`, { responseType: 'blob' }),
  poster: (competitionId) => api.get(`${basePath}/certificates/meets/${competitionId}/poster.pdf`, { responseType: 'blob' }),
  resetDryRun: (competitionId) => api.post(`${basePath}/certificates/meets/${competitionId}/reset-dry-run`),
  pdf: (issueId, dl = false) => api.get(`${basePath}/certificates/issues/${issueId}/pdf`, { params: dl ? { dl: 1 } : {}, responseType: 'blob' }),
  revoke: (issueId, data) => api.post(`${basePath}/certificates/issues/${issueId}/revoke`, data),
  correct: (issueId, data) => api.put(`${basePath}/certificates/issues/${issueId}`, data),
  // Email coaches desk
  emailStatus: (competitionId) => api.get(`${basePath}/certificates/meets/${competitionId}/email`),
  emailSend: (competitionId, data) => api.post(`${basePath}/certificates/meets/${competitionId}/email/send`, data, { timeout: 600000 }),
  emailContinue: (competitionId, data) => api.post(`${basePath}/certificates/meets/${competitionId}/email/continue`, data, { timeout: 600000 }),
  emailCancel: (competitionId, data) => api.post(`${basePath}/certificates/meets/${competitionId}/email/cancel`, data),
  emailRetry: (competitionId) => api.post(`${basePath}/certificates/meets/${competitionId}/email/retry`),
});

export const superAdminCertificatesAPI = createCertificatesAPI('/superadmin');
export const adminCertificatesAPI = createCertificatesAPI('/admin');

/** Open a PDF blob in a new tab (falls back to saving it when pop-ups are blocked). */
export function openBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const win = window.open(url, '_blank', 'noopener');
  if (!win) {
    const a = document.createElement('a');
    a.href = url;
    a.download = name || 'certificate.pdf';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** Save a Blob as a file. */
export function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/** The file name the server picked (Content-Disposition), else a fallback. */
export function fileNameOf(response, fallback) {
  const cd = response?.headers?.['content-disposition'] || '';
  const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  if (star) return decodeURIComponent(star[1]);
  const plain = /filename="([^"]+)"/i.exec(cd);
  return plain ? plain[1] : fallback;
}

/** An axios blob error carries JSON; read its message. */
export async function blobErrorMessage(error, fallback = 'Something went wrong') {
  const data = error?.response?.data;
  if (data instanceof Blob) {
    try {
      const json = JSON.parse(await data.text());
      return json?.error?.message || json?.message || fallback;
    } catch {
      return fallback;
    }
  }
  return error?.response?.data?.error?.message || error?.message || fallback;
}
