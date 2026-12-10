import { apiError, fallbackMessage, networkError } from './management-api.js';

// School setup API (Phase 1). Session-cookie transport, same as the other
// management clients. Errors carry the server's message, `status` and `code`
// (`invalid`, `duplicate`, `in_use`, `year_closed`, `overlap`, `over_allocated`,
// `not_eligible`, `mismatch`, `rule`, `not_found`, `forbidden`).
const BASE = '/api/management/school';

async function request(path, method = 'GET', body) {
  let response;
  try {
    response = await fetch(`${BASE}${path}`, {
      method,
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw networkError();
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw apiError(response, data, fallbackMessage(response, { mutating: method !== 'GET', path: `/school${path}` }));
  }
  return data;
}

const id = (value) => encodeURIComponent(value);
const yearQuery = (yearId) => (yearId ? `?yearId=${id(yearId)}` : '');

export const schoolApi = {
  getSetup: (yearId) => request(`/setup${yearQuery(yearId)}`),
  getRequirements: (yearId) => request(`/requirements${yearQuery(yearId)}`),

  createYear: (body) => request('/years', 'POST', body),
  updateYear: (yearId, body) => request(`/years/${id(yearId)}`, 'PATCH', body),
  deleteYear: (yearId) => request(`/years/${id(yearId)}`, 'DELETE'),

  createTerm: (yearId, body) => request(`/years/${id(yearId)}/terms`, 'POST', body),
  updateTerm: (termId, body) => request(`/terms/${id(termId)}`, 'PATCH', body),
  deleteTerm: (termId) => request(`/terms/${id(termId)}`, 'DELETE'),

  createGrade: (body) => request('/grades', 'POST', body),
  updateGrade: (gradeId, body) => request(`/grades/${id(gradeId)}`, 'PATCH', body),
  deleteGrade: (gradeId) => request(`/grades/${id(gradeId)}`, 'DELETE'),

  createSection: (body) => request('/sections', 'POST', body),
  updateSection: (sectionId, body) => request(`/sections/${id(sectionId)}`, 'PATCH', body),
  deleteSection: (sectionId) => request(`/sections/${id(sectionId)}`, 'DELETE'),

  createSubject: (body) => request('/subjects', 'POST', body),
  updateSubject: (subjectId, body) => request(`/subjects/${id(subjectId)}`, 'PATCH', body),
  deleteSubject: (subjectId) => request(`/subjects/${id(subjectId)}`, 'DELETE'),

  createCurriculumRow: (body) => request('/curriculum', 'POST', body),
  updateCurriculumRow: (rowId, body) => request(`/curriculum/${id(rowId)}`, 'PATCH', body),
  deleteCurriculumRow: (rowId) => request(`/curriculum/${id(rowId)}`, 'DELETE'),

  createBook: (rowId, body) => request(`/curriculum/${id(rowId)}/books`, 'POST', body),
  updateBook: (bookId, body) => request(`/books/${id(bookId)}`, 'PATCH', body),
  deleteBook: (bookId) => request(`/books/${id(bookId)}`, 'DELETE'),

  createBellTemplate: (body) => request('/bell-templates', 'POST', body),
  saveBellTemplate: (templateId, body) => request(`/bell-templates/${id(templateId)}`, 'PUT', body),
  deleteBellTemplate: (templateId) => request(`/bell-templates/${id(templateId)}`, 'DELETE'),
  saveWeek: (yearId, days) => request(`/years/${id(yearId)}/week`, 'PUT', { days }),

  createTeacher: (body) => request('/teachers', 'POST', body),
  updateTeacher: (teacherId, body) => request(`/teachers/${id(teacherId)}`, 'PATCH', body),
  archiveTeacher: (teacherId) => request(`/teachers/${id(teacherId)}`, 'DELETE'),
  saveEligibility: (teacherId, items) => request(`/teachers/${id(teacherId)}/eligibility`, 'PUT', { items }),

  saveAssignment: (body) => request('/assignments', 'PUT', body),
};
