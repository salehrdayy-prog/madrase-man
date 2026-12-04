// api.js — کلاینت یکپارچه API سامانه هوشمند مدیریت مدرسه
// تمام درخواست‌ها از API بک‌اند اصلی روی Render عبور می‌کنند.
const API_BASE = "https://madrase-man.onrender.com/api";

function getToken() {
  return localStorage.getItem("authToken") || null;
}

function setToken(token) {
  if (token) localStorage.setItem("authToken", token);
  else localStorage.removeItem("authToken");
}

async function apiRequest(endpoint, method = "GET", body = null, options = {}) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), options.timeout || 60000);
  try {
    const token = getToken();
    const headers = { Accept: "application/json" };
    if (body !== null) headers["Content-Type"] = "application/json";
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetch(`${API_BASE}${endpoint}`, {
      method,
      headers,
      body: body === null ? undefined : JSON.stringify(body),
      signal: controller.signal
    });
    const raw = await response.text();
    let data;
    try { data = raw ? JSON.parse(raw) : {}; }
    catch {
      return { ok: false, error: response.status >= 502 ? "سرور در حال راه‌اندازی است؛ کمی بعد دوباره تلاش کنید." : "پاسخ سرور قابل‌خواندن نیست.", status: response.status };
    }
    if (!response.ok) {
      return { ok: false, error: data.error || data.message || "درخواست ناموفق بود.", status: response.status, data };
    }
    return { ok: true, data, status: response.status };
  } catch (error) {
    return { ok: false, error: error.name === "AbortError" ? "زمان پاسخ‌گویی سرور تمام شد." : `خطای شبکه: ${error.message}` };
  } finally {
    clearTimeout(timeoutId);
  }
}

function apiQuery(path, values = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && value !== null && value !== "") query.set(key, String(value));
  }
  const suffix = query.toString();
  return suffix ? `${path}?${suffix}` : path;
}

// راه‌اندازی و ورود
const setupAdmin = (ownerSecret, username, password, schoolName) =>
  apiRequest("/setup/admin", "POST", { ownerSecret, username, password, schoolName });
async function loginAdmin(username, password) {
  const result = await apiRequest("/login/admin", "POST", { username, password });
  if (result.ok && result.data.token) setToken(result.data.token);
  return result;
}
async function loginTeacher(schoolName, username, password) {
  const result = await apiRequest("/login/teacher", "POST", { schoolName, username, password });
  if (result.ok && result.data.token) setToken(result.data.token);
  return result;
}
async function loginStudent(className, name, password) {
  const result = await apiRequest("/login/student", "POST", { className, name, password });
  if (result.ok && result.data.token) setToken(result.data.token);
  return result;
}
function logout() {
  setToken(null);
  localStorage.removeItem("currentUser");
  window.location.href = "index.html";
}

// مدیر مدرسه
const getAllTeachers = () => apiRequest("/admin/teachers");
const createTeacher = (username, password, schoolName) => apiRequest("/admin/teachers", "POST", { username, password, schoolName });
const deleteTeacher = id => apiRequest(`/admin/teachers/${encodeURIComponent(id)}`, "DELETE");
const getTeacherDetails = id => apiRequest(`/admin/teacher-details/${encodeURIComponent(id)}`);
const showTeacherPassword = (id, adminPassword) => apiRequest(`/admin/teachers/${encodeURIComponent(id)}/password`, "POST", { adminPassword });
const resetTeacherPassword = (id, adminPassword, newPassword = "") => apiRequest(`/admin/teachers/${encodeURIComponent(id)}/reset-password`, "POST", { adminPassword, newPassword });
const showStudentPasswordAsAdmin = (id, adminPassword) => apiRequest(`/admin/students/${encodeURIComponent(id)}/password`, "POST", { adminPassword });

// کلاس‌ها و دانش‌آموزان معلم
const getTeacherClasses = () => apiRequest("/teacher/classes");
const getTeacherClass = id => apiRequest(`/teacher/classes/${encodeURIComponent(id)}`);
const createClass = (name, subject) => apiRequest("/teacher/classes", "POST", { name, subject });
const updateClass = (id, name, subject) => apiRequest(`/teacher/classes/${encodeURIComponent(id)}`, "PUT", { name, subject });
const deleteClass = id => apiRequest(`/teacher/classes/${encodeURIComponent(id)}`, "DELETE");
const getClassStudents = classId => apiRequest(`/teacher/classes/${encodeURIComponent(classId)}/students`);
const createStudents = (classId, names) => apiRequest(`/teacher/classes/${encodeURIComponent(classId)}/students`, "POST", { names });
const deleteStudent = id => apiRequest(`/teacher/students/${encodeURIComponent(id)}`, "DELETE");
const showStudentPasswordAsTeacher = (id, teacherPassword) => apiRequest(`/teacher/students/${encodeURIComponent(id)}/password`, "POST", { teacherPassword });
const resetStudentPassword = id => apiRequest(`/teacher/reset-student-password/${encodeURIComponent(id)}`, "POST", {});

// نمرات، حضور و غیاب و گزارش‌ها
const getClassGrades = classId => apiRequest(`/teacher/classes/${encodeURIComponent(classId)}/grades`);
const addGrade = (classId, studentId, grade, date) => apiRequest(`/teacher/classes/${encodeURIComponent(classId)}/grades`, "POST", { studentId, grade, date });
const deleteGrade = id => apiRequest(`/teacher/grades/${encodeURIComponent(id)}`, "DELETE");
const getClassAttendance = (classId, date) => apiRequest(apiQuery(`/teacher/classes/${encodeURIComponent(classId)}/attendance`, { date }));
const setAttendance = (classId, studentId, date, status) => apiRequest(`/teacher/classes/${encodeURIComponent(classId)}/attendance`, "POST", { studentId, date, status });
const getTeacherReport = values => apiRequest(apiQuery("/teacher/reports", values));
const getTeacherTermReport = values => apiRequest(apiQuery("/teacher/term-report", values));

// تکالیف و رویدادهای آموزشی موجود در سامانه
const getAssignments = () => apiRequest("/teacher/assignments");
const createAssignment = (title, className, dueDate, description) => apiRequest("/teacher/assignments", "POST", { title, className, dueDate, description });
const deleteAssignment = id => apiRequest(`/teacher/assignments/${encodeURIComponent(id)}`, "DELETE");
const getEvents = () => apiRequest("/teacher/events");
const createEvent = (title, className, date, description) => apiRequest("/teacher/events", "POST", { title, className, date, description });
const deleteEvent = id => apiRequest(`/teacher/events/${encodeURIComponent(id)}`, "DELETE");

// پنل دانش‌آموز
const getStudentGrades = () => apiRequest("/student/grades");
const getStudentAttendance = () => apiRequest("/student/attendance");
const getStudentAssignments = () => apiRequest("/student/assignments");
const getStudentEvents = () => apiRequest("/student/events");
const changeStudentPassword = (oldPassword, newPassword) => apiRequest("/user/change-password", "POST", { oldPassword, newPassword });

// دستیار روزانه مدرسه
const dailyAssistant = {
  dashboard: () => apiRequest("/daily-assistant/dashboard"),
  workspace: values => apiRequest(apiQuery("/daily-assistant/workspace", values)),
  classes: () => apiRequest("/daily-assistant/classes"),
  tasks: values => apiRequest(apiQuery("/daily-assistant/tasks", values)),
  createTask: body => apiRequest("/daily-assistant/tasks", "POST", body),
  completeTask: id => apiRequest(`/daily-assistant/tasks/${encodeURIComponent(id)}/complete`, "POST", {}),
  cancelTask: id => apiRequest(`/daily-assistant/tasks/${encodeURIComponent(id)}/cancel`, "POST", {}),
  schedule: values => apiRequest(apiQuery("/daily-assistant/schedule", values)),
  createSchedule: body => apiRequest("/daily-assistant/schedule", "POST", body),
  updateSchedule: (id, body) => apiRequest(`/daily-assistant/schedule/${encodeURIComponent(id)}`, "PUT", body),
  deleteSchedule: id => apiRequest(`/daily-assistant/schedule/${encodeURIComponent(id)}`, "DELETE"),
  calendar: values => apiRequest(apiQuery("/daily-assistant/calendar", values)),
  createCalendarEvent: body => apiRequest("/daily-assistant/calendar", "POST", body),
  updateCalendarEvent: (id, body) => apiRequest(`/daily-assistant/calendar/${encodeURIComponent(id)}`, "PUT", body),
  deleteCalendarEvent: id => apiRequest(`/daily-assistant/calendar/${encodeURIComponent(id)}`, "DELETE"),
  attendanceReminders: () => apiRequest("/daily-assistant/attendance-reminders"),
  saveAttendanceReminders: body => apiRequest("/daily-assistant/attendance-reminders", "PUT", body),
  reports: values => apiRequest(apiQuery("/daily-assistant/reports", values)),
  teacherPerformance: values => apiRequest(apiQuery("/daily-assistant/teacher-performance", values)),
  smartSummary: values => apiRequest(apiQuery("/daily-assistant/smart-summary", values)),
  teamTasks: values => apiRequest(apiQuery("/daily-assistant/team-tasks", values)),
  notifications: values => apiRequest(apiQuery("/daily-assistant/notifications", values)),
  markNotificationRead: id => apiRequest(`/daily-assistant/notifications/${encodeURIComponent(id)}/read`, "POST", {}),
  createNotification: body => apiRequest("/daily-assistant/notifications", "POST", body),
  broadcast: body => apiRequest("/daily-assistant/notifications/broadcast", "POST", body),
  preferences: () => apiRequest("/daily-assistant/preferences"),
  savePreferences: body => apiRequest("/daily-assistant/preferences", "PATCH", body),
  schoolSummary: () => apiRequest("/daily-assistant/school-summary"),
  baleLinkStatus: () => apiRequest("/daily-assistant/bale-link-status"),
  createBaleLinkCode: () => apiRequest("/daily-assistant/bale-link-code", "POST", {})
};
