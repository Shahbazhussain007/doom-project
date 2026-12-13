const express = require('express');
const helmet = require('helmet');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const mysql = require('mysql2/promise');
const rateLimit = require('express-rate-limit');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT || 8080);
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '20kb' }));
app.use('/api/', rateLimit({ windowMs: 15 * 60 * 1000, limit: 180, standardHeaders: 'draft-7', legacyHeaders: false }));

const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'fikarapp', password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME || 'fikarplus', waitForConnections: true, connectionLimit: 10,
  timezone: '+05:30', decimalNumbers: true
});

const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const cleanPhone = value => String(value || '').replace(/\D/g, '').slice(-10);
const validDate = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) && !Number.isNaN(Date.parse(value));
function signToken(user) { return jwt.sign({ id: user.id, role: user.role, name: user.name, phone: user.phone }, JWT_SECRET, { expiresIn: '12h' }); }
function auth(req, res, next) {
  const raw = req.headers.authorization || '';
  try { req.user = jwt.verify(raw.replace(/^Bearer\s+/i, ''), JWT_SECRET); next(); }
  catch { return res.status(401).json({ error: 'Please login again.' }); }
}
function adminOnly(req, res, next) { if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Admin access only.' }); next(); }

async function initDb() {
  await pool.query(`CREATE TABLE IF NOT EXISTS users (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, name VARCHAR(100) NOT NULL,
    phone VARCHAR(10) NOT NULL UNIQUE, password_hash VARCHAR(255) NOT NULL,
    role ENUM('patient','admin') NOT NULL DEFAULT 'patient', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB`);
  await pool.query(`CREATE TABLE IF NOT EXISTS doctors (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, name VARCHAR(120) NOT NULL, specialty VARCHAR(120) NOT NULL,
    qualification VARCHAR(160) DEFAULT '', clinic VARCHAR(160) DEFAULT 'Fikar Plus Clinic',
    start_time TIME NOT NULL DEFAULT '09:00:00', end_time TIME NOT NULL DEFAULT '17:00:00',
    slot_minutes INT NOT NULL DEFAULT 15, active BOOLEAN NOT NULL DEFAULT TRUE, current_token INT NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB`);
  await pool.query(`CREATE TABLE IF NOT EXISTS appointments (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, user_id BIGINT UNSIGNED NOT NULL, doctor_id BIGINT UNSIGNED NOT NULL,
    appointment_date DATE NOT NULL, token_no INT NOT NULL, reason VARCHAR(500) DEFAULT '',
    status ENUM('waiting','called','completed','cancelled') NOT NULL DEFAULT 'waiting',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_doctor_date_token (doctor_id, appointment_date, token_no),
    INDEX idx_user_date (user_id, appointment_date), INDEX idx_doctor_date (doctor_id, appointment_date),
    CONSTRAINT fk_appt_user FOREIGN KEY (user_id) REFERENCES users(id),
    CONSTRAINT fk_appt_doctor FOREIGN KEY (doctor_id) REFERENCES doctors(id)
  ) ENGINE=InnoDB`);
  const [admins] = await pool.execute("SELECT id FROM users WHERE role='admin' LIMIT 1");
  if (!admins.length) {
    const hash = await bcrypt.hash(process.env.ADMIN_PASSWORD, 12);
    await pool.execute("INSERT INTO users(name,phone,password_hash,role) VALUES(?,?,?,'admin')",
      [process.env.ADMIN_NAME || 'Fikar Plus Admin', cleanPhone(process.env.ADMIN_PHONE), hash]);
  }
  const [docs] = await pool.query('SELECT id FROM doctors LIMIT 1');
  if (!docs.length) {
    await pool.query('INSERT INTO doctors(name,specialty,qualification,clinic,start_time,end_time,slot_minutes) VALUES ?',[ [
      ['Dr. Ayesha Khan (Demo)','General Physician','MBBS','Fikar Plus Clinic','09:00:00','13:00:00',15],
      ['Dr. Rahul Sharma (Demo)','General Physician','MBBS','Fikar Plus Clinic','16:00:00','20:00:00',15]
    ] ]);
  }
  await pool.query("UPDATE doctors SET active=0 WHERE name IN ('Dr. Ayesha Khan (Demo)','Dr. Rahul Sharma (Demo)')");
  await pool.execute("INSERT INTO doctors(name,specialty,qualification,clinic,start_time,end_time,slot_minutes) SELECT 'Dr. Murti Ramani','Consultation','','Fikar Plus Clinic','09:00:00','17:00:00',15 WHERE NOT EXISTS (SELECT 1 FROM doctors WHERE name='Dr. Murti Ramani')");
  await pool.execute("INSERT INTO doctors(name,specialty,qualification,clinic,start_time,end_time,slot_minutes) SELECT 'Dr. Chughlani','Consultation','','Fikar Plus Clinic','09:00:00','17:00:00',15 WHERE NOT EXISTS (SELECT 1 FROM doctors WHERE name='Dr. Chughlani')");
}

app.get('/api/health', asyncRoute(async (_req,res) => { await pool.query('SELECT 1'); res.json({ status:'ok', app:'Fikar Plus Doctor', database:'connected' }); }));
app.get('/api/doctors', asyncRoute(async (_req,res) => {
  const [rows] = await pool.query('SELECT id,name,specialty,qualification,clinic,start_time,end_time,slot_minutes FROM doctors WHERE active=1 ORDER BY name');
  res.json(rows);
}));
app.post('/api/register', asyncRoute(async (req,res) => {
  const name = String(req.body.name || '').trim().slice(0,100); const phone = cleanPhone(req.body.phone); const password = String(req.body.password || '');
  if (name.length < 2 || phone.length !== 10 || password.length < 8) return res.status(400).json({ error:'Name, 10-digit mobile number and password (8+ characters) are required.' });
  const hash = await bcrypt.hash(password,12);
  try { const [r] = await pool.execute("INSERT INTO users(name,phone,password_hash,role) VALUES(?,?,?,'patient')",[name,phone,hash]);
    const user = { id:r.insertId, name, phone, role:'patient' }; res.status(201).json({ token:signToken(user), user });
  } catch(e) { if(e.code==='ER_DUP_ENTRY') return res.status(409).json({ error:'This mobile number is already registered. Please login.' }); throw e; }
}));
app.post('/api/login', asyncRoute(async (req,res) => {
  const phone = cleanPhone(req.body.phone); const password = String(req.body.password || '');
  const [rows] = await pool.execute('SELECT id,name,phone,password_hash,role FROM users WHERE phone=? LIMIT 1',[phone]);
  if (!rows.length || !(await bcrypt.compare(password,rows[0].password_hash))) return res.status(401).json({ error:'Mobile number or password is incorrect.' });
  const u = rows[0]; const user = { id:u.id,name:u.name,phone:u.phone,role:u.role }; res.json({ token:signToken(user), user });
}));
app.get('/api/me', auth, (req,res) => res.json({ user:req.user }));

app.post('/api/appointments', auth, asyncRoute(async (req,res) => {
  if(req.user.role!=='patient') return res.status(403).json({error:'Patient login required.'});
  const doctorId = Number(req.body.doctorId); const date = String(req.body.date || ''); const reason = String(req.body.reason || '').trim().slice(0,500);
  if(!Number.isInteger(doctorId) || doctorId<1 || !validDate(date) || date < new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'})) return res.status(400).json({error:'Choose a valid doctor and a date from today onwards.'});
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [docs] = await conn.execute('SELECT id,name,start_time,end_time,slot_minutes FROM doctors WHERE id=? AND active=1 FOR UPDATE',[doctorId]);
    if(!docs.length) throw Object.assign(new Error('Doctor is not available.'),{status:404});
    const doc = docs[0];
    const [existing] = await conn.execute("SELECT id FROM appointments WHERE user_id=? AND doctor_id=? AND appointment_date=? AND status<>'cancelled' LIMIT 1",[req.user.id,doctorId,date]);
    if(existing.length) throw Object.assign(new Error('You already have an appointment with this doctor on this date.'),{status:409});
    const [counts] = await conn.execute("SELECT COALESCE(MAX(token_no),0)+1 AS nextToken FROM appointments WHERE doctor_id=? AND appointment_date=?",[doctorId,date]);
    const tokenNo = Number(counts[0].nextToken);
    const [sh,sm] = String(doc.start_time).slice(0,8).split(':').map(Number);
    const [eh,em] = String(doc.end_time).slice(0,8).split(':').map(Number);
    const estimatedMinutes = sh*60+sm+(tokenNo-1)*Number(doc.slot_minutes);
    if (estimatedMinutes >= eh*60+em) throw Object.assign(new Error('All appointment slots are full for this date. Please choose another date.'),{status:409});
    const [ins] = await conn.execute('INSERT INTO appointments(user_id,doctor_id,appointment_date,token_no,reason) VALUES(?,?,?,?,?)',[req.user.id,doctorId,date,tokenNo,reason]);
    await conn.commit();
    const start = String(doc.start_time).slice(0,5); const [hh,mm] = start.split(':').map(Number); const mins = hh*60+mm+(tokenNo-1)*Number(doc.slot_minutes);
    const estimate = String(Math.floor(mins/60)%24).padStart(2,'0')+':'+String(mins%60).padStart(2,'0');
    res.status(201).json({ id:ins.insertId,doctor:doc.name,tokenNo,date,estimatedTime:estimate,slotMinutes:doc.slot_minutes });
  } catch(e) { await conn.rollback(); throw e; } finally { conn.release(); }
}));
app.get('/api/appointments/mine', auth, asyncRoute(async (req,res) => {
  const [rows] = await pool.execute(`SELECT a.id,a.appointment_date AS date,a.token_no AS tokenNo,a.reason,a.status,
    d.name AS doctor,d.specialty,d.start_time,d.slot_minutes,
    GREATEST(a.token_no-COALESCE(q.current_token,0)-1,0) AS peopleAhead
    FROM appointments a JOIN doctors d ON d.id=a.doctor_id
    LEFT JOIN (SELECT doctor_id,appointment_date,MAX(CASE WHEN status IN ('called','completed') THEN token_no ELSE 0 END) AS current_token FROM appointments GROUP BY doctor_id,appointment_date) q
    ON q.doctor_id=a.doctor_id AND q.appointment_date=a.appointment_date
    WHERE a.user_id=? ORDER BY a.appointment_date DESC,a.token_no DESC LIMIT 50`,[req.user.id]);
  res.json(rows.map(a=>{ const [h,m]=String(a.start_time).slice(0,5).split(':').map(Number); const t=h*60+m+(Number(a.tokenNo)-1)*Number(a.slot_minutes);
    return {...a,estimatedTime:String(Math.floor(t/60)%24).padStart(2,'0')+':'+String(t%60).padStart(2,'0')}; }));
}));
app.get('/api/queue/:doctorId', asyncRoute(async (req,res) => {
  const date = String(req.query.date || new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'})); if(!validDate(date)) return res.status(400).json({error:'Invalid date.'});
  const [rows] = await pool.execute(`SELECT
    COALESCE(MAX(CASE WHEN status IN ('called','completed') THEN token_no ELSE 0 END),0) AS currentToken,
    COALESCE(SUM(CASE WHEN status='waiting' THEN 1 ELSE 0 END),0) AS waitingCount,
    MIN(CASE WHEN status='waiting' THEN token_no ELSE NULL END) AS nextToken
    FROM appointments WHERE doctor_id=? AND appointment_date=?`,[Number(req.params.doctorId),date]);
  res.json({date,currentToken:Number(rows[0].currentToken),waitingCount:Number(rows[0].waitingCount),nextToken:rows[0].nextToken});
}));
app.post('/api/appointments/:id/cancel', auth, asyncRoute(async (req,res) => {
  const [r] = await pool.execute("UPDATE appointments SET status='cancelled' WHERE id=? AND user_id=? AND status='waiting'",[Number(req.params.id),req.user.id]);
  if(!r.affectedRows) return res.status(404).json({error:'Waiting appointment not found.'}); res.json({ok:true});
}));

app.get('/api/admin/appointments', auth, adminOnly, asyncRoute(async (req,res) => {
  const date = String(req.query.date || new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'})); if(!validDate(date)) return res.status(400).json({error:'Invalid date.'});
  const [rows] = await pool.execute(`SELECT a.id,a.appointment_date AS date,a.token_no AS tokenNo,a.reason,a.status,
    u.name AS patient,u.phone,d.name AS doctor,d.id AS doctorId,d.start_time,d.slot_minutes
    FROM appointments a JOIN users u ON u.id=a.user_id JOIN doctors d ON d.id=a.doctor_id
    WHERE a.appointment_date=? ORDER BY d.name,a.token_no`,[date]);
  res.json(rows.map(a=>{const [h,m]=String(a.start_time).slice(0,5).split(':').map(Number);const t=h*60+m+(a.tokenNo-1)*a.slot_minutes;return {...a,estimatedTime:String(Math.floor(t/60)%24).padStart(2,'0')+':'+String(t%60).padStart(2,'0')};}));
}));
app.post('/api/admin/doctors', auth, adminOnly, asyncRoute(async (req,res) => {
  const name=String(req.body.name||'').trim().slice(0,120), specialty=String(req.body.specialty||'').trim().slice(0,120);
  const qualification=String(req.body.qualification||'').trim().slice(0,160), clinic=String(req.body.clinic||'Fikar Plus Clinic').trim().slice(0,160);
  const start=String(req.body.startTime||'09:00'), end=String(req.body.endTime||'17:00'), slot=Number(req.body.slotMinutes||15);
  if(name.length<3||specialty.length<2||!/^([01]\d|2[0-3]):[0-5]\d$/.test(start)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(end)||end<=start||!Number.isInteger(slot)||slot<5||slot>120) return res.status(400).json({error:'Enter valid doctor details and working hours.'});
  const [r]=await pool.execute('INSERT INTO doctors(name,specialty,qualification,clinic,start_time,end_time,slot_minutes) VALUES(?,?,?,?,?,?,?)',[name,specialty,qualification,clinic,start,end,slot]); res.status(201).json({id:r.insertId});
}));
app.patch('/api/admin/doctors/:id', auth, adminOnly, asyncRoute(async (req,res) => {
  const active = req.body.active ? 1 : 0; const [r]=await pool.execute('UPDATE doctors SET active=? WHERE id=?',[active,Number(req.params.id)]);
  if(!r.affectedRows) return res.status(404).json({error:'Doctor not found.'}); res.json({ok:true});
}));
app.patch('/api/admin/appointments/:id/date', auth, adminOnly, asyncRoute(async (req,res) => {
  const date=String(req.body.date||'');
  if(!validDate(date)||date<new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'})) return res.status(400).json({error:'Choose a valid appointment date from today onwards.'});
  const conn=await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows]=await conn.execute('SELECT id,doctor_id,appointment_date,token_no,status FROM appointments WHERE id=? FOR UPDATE',[Number(req.params.id)]);
    if(!rows.length) throw Object.assign(new Error('Appointment not found.'),{status:404});
    const appt=rows[0];
    if(appt.status==='cancelled'||appt.status==='completed') throw Object.assign(new Error('This appointment is already closed.'),{status:409});
    const [docRows]=await conn.execute('SELECT start_time,end_time,slot_minutes FROM doctors WHERE id=? FOR UPDATE',[appt.doctor_id]);
    const doc=docRows[0];
    const [counts]=await conn.execute("SELECT COALESCE(MAX(token_no),0)+1 AS nextToken FROM appointments WHERE doctor_id=? AND appointment_date=? AND status<>'cancelled' AND id<>?",[appt.doctor_id,date,appt.id]);
    const nextToken=Number(counts[0].nextToken);
    const [sh,sm]=String(doc.start_time).slice(0,8).split(':').map(Number);
    const [eh,em]=String(doc.end_time).slice(0,8).split(':').map(Number);
    if(sh*60+sm+(nextToken-1)*Number(doc.slot_minutes)>=eh*60+em) throw Object.assign(new Error('No slots are left for this doctor on that date.'),{status:409});
    await conn.execute('UPDATE appointments SET appointment_date=?,token_no=? WHERE id=?',[date,nextToken,appt.id]);
    await conn.commit();
    res.json({ok:true,date,tokenNo:nextToken});
  } catch(e) { await conn.rollback(); throw e; } finally { conn.release(); }
}));
app.post('/api/admin/appointments/:id/status', auth, adminOnly, asyncRoute(async (req,res) => {
  const status=String(req.body.status||''); if(!['called','completed','cancelled'].includes(status)) return res.status(400).json({error:'Invalid status.'});
  const [r]=await pool.execute("UPDATE appointments SET status=? WHERE id=? AND status IN ('waiting','called')",[status,Number(req.params.id)]);
  if(!r.affectedRows) return res.status(404).json({error:'Appointment not found or already closed.'}); res.json({ok:true});
}));

app.use(express.static(path.join(__dirname,'public')));
app.use((err,_req,res,_next)=>{ console.error(err); res.status(err.status||500).json({error:err.status?err.message:'Server error. Please try again.'}); });

initDb().then(()=>app.listen(PORT,'0.0.0.0',()=>console.log(`Fikar Plus running on ${PORT}`))).catch(err=>{console.error('Startup failed:',err);process.exit(1);});