import 'dotenv/config';
import jwt from 'jsonwebtoken';

const base = 'http://localhost:4000/api';
const token = jwt.sign({ id: 1 }, process.env.JWT_SECRET, { expiresIn: '30m' });
const stamp = Date.now();
const password = 'TempPassword123!';

async function call(path, method = 'GET', body) {
  const res = await fetch(base + path, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

const adminEmail = `qa.uiadmin.${stamp}@example.org`;
const userEmail = `qa.uiuser.${stamp}@example.org`;

const admin = await call('/admin/users', 'POST', {
  name: 'QA UI Admin', email: adminEmail, password,
  role: 'admin', roleSlugs: ['admin']
});
console.log('ADMIN', admin.status, JSON.stringify(admin.data));

const user = await call('/admin/users', 'POST', {
  name: 'QA UI User', email: userEmail, password,
  role: 'requestor', roleSlugs: ['requestor'], departmentId: 3
});
console.log('USER', user.status, JSON.stringify(user.data));
console.log('CREDS', JSON.stringify({ adminEmail, userEmail, password }));
