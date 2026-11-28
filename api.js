// api.js — کلاینت API برای سامانه مدیریت مدرسه
const API_BASE = "https://YOUR-APP.onrender.com/api";  // ← آدرس Render خودت رو بذار

function getToken() {
  return localStorage.getItem("authToken") || null;
}

function setToken(token) {
  if (token) localStorage.setItem("authToken", token);
  else localStorage.removeItem("authToken");
}

async function apiRequest(endpoint, method = "GET", body = null) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 60000);

  try {
    const token = getToken();
    const reqOptions = {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token && { Authorization: `Bearer ${token}` }),
      },
      signal: controller.signal,
    };
    if (body) reqOptions.body = JSON.stringify(body);

    const res = await fetch(`${API_BASE}${endpoint}`, reqOptions);
    const text = await res.text();

    let data;
    try {
      data = JSON.parse(text);
    } catch {
      if (res.status === 502 || res.status === 503 || res.status === 504) {
        return { ok: false, error: "سرور در حال بیدار شدن است" };
      }
      return { ok: false, error: "پاسخ نامعتبر از سرور" };
    }

    if (!res.ok) {
      return { ok: false, error: data.error || "خطا", status: res.status, data };
    }

    return { ok: true, data };
  } catch (err) {
    if (err.name === "AbortError") return { ok: false, error: "سرور پاسخ نداد" };
    return { ok: false, error: "خطای شبکه: " + err.message };
  } finally {
    clearTimeout(timeoutId);
  }
}

// ===== Setup اولیه =====
async function setupAdmin(ownerSecret, username, password, schoolName) {
  return apiRequest("/setup/admin", "POST", { ownerSecret, username, password, schoolName });
}

// ===== ورود =====
async function loginAdmin(username, password) {
  const res = await apiRequest("/login/admin", "POST", { username, password });
  if (res.ok && res.data.token) setToken(res.data.token);
  return res;
}

async function loginTeacher(username, password) {
  const res = await apiRequest("/login/teacher", "POST", { username, password });
  if (res.ok && res.data.token) setToken(res.data.token);
  return res;
}

async function loginStudent(className, name, password) {
  const res = await apiRequest("/login/student", "POST", { className, name, password });
  if (res.ok && res.data.token) setToken(res.data.token);
  return res;
}

function logout() {
  setToken(null);
  localStorage.removeItem("currentUser");
  window.location.href = "index.html";
}

// ===== مدیر =====
async function activateSubscription(code) {
  return apiRequest("/admin/activate", "POST", { code });
}
async function getAllTeachers() {
  return apiRequest("/admin/teachers");
}
async function createTeacher(username, password, schoolName) {
  return apiRequest("/admin/teachers", "POST", { username, password, schoolName });
}
async function deleteTeacher(id) {
  return apiRequest(`/admin/teachers/${id}`, "DELETE");
}
async function getAdminReport() {
  return apiRequest("/admin/report");
}

// ===== معلم: کلاس‌ها =====
async function getTeacherClasses() {
  return apiRequest("/teacher/classes");
}
async function createClass(name, subject) {
  return apiRequest("/teacher/classes", "POST", { name, subject });
}
async function deleteClass(id) {
  return apiRequest(`/teacher/classes/${id}`, "DELETE");
}

// ===== معلم: دانش‌آموزان =====
async function getClassStudents(classId) {
  return apiRequest(`/teacher/classes/${classId}/students`);
}
async function createStudent(classId, name, password) {
  return apiRequest(`/teacher/classes/${classId}/students`, "POST", { name, password });
}
async function deleteStudent(id) {
  return apiRequest(`/teacher/students/${id}`, "DELETE");
}

// ===== معلم: نمرات =====
async function getClassGrades(classId) {
  return apiRequest(`/teacher/classes/${classId}/grades`);
}
async function addGrade(classId, studentId, grade, date) {
  return apiRequest(`/teacher/classes/${classId}/grades`, "POST", { studentId, grade, date });
}
async function deleteGrade(id) {
  return apiRequest(`/teacher/grades/${id}`, "DELETE");
}

// ===== معلم: حضور =====
async function getClassAttendance(classId, date) {
  const query = date ? `?date=${date}` : "";
  return apiRequest(`/teacher/classes/${classId}/attendance${query}`);
}
async function setAttendance(classId, studentId, date, status) {
  return apiRequest(`/teacher/classes/${classId}/attendance`, "POST", { studentId, date, status });
}

// ===== معلم: امتیازات =====
async function getClassScores(classId) {
  return apiRequest(`/teacher/classes/${classId}/scores`);
}
async function addScore(classId, studentId, date, change) {
  return apiRequest(`/teacher/classes/${classId}/scores`, "POST", { studentId, date, change });
}

// ===== معلم: تکالیف و رویدادها =====
async function getAssignments() {
  return apiRequest("/teacher/assignments");
}
async function createAssignment(title, className, dueDate, description) {
  return apiRequest("/teacher/assignments", "POST", { title, className, dueDate, description });
}
async function deleteAssignment(id) {
  return apiRequest(`/teacher/assignments/${id}`, "DELETE");
}

async function getEvents() {
  return apiRequest("/teacher/events");
}
async function createEvent(title, className, date, description) {
  return apiRequest("/teacher/events", "POST", { title, className, date, description });
}
async function deleteEvent(id) {
  return apiRequest(`/teacher/events/${id}`, "DELETE");
}

// ===== دانش‌آموز =====
async function getStudentGrades() {
  return apiRequest("/student/grades");
}
async function getStudentAttendance() {
  return apiRequest("/student/attendance");
}
async function getStudentScores() {
  return apiRequest("/student/scores");
}
async function getStudentAssignments() {
  return apiRequest("/student/assignments");
}
async function getStudentEvents() {
  return apiRequest("/student/events");
}
