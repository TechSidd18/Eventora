# Eventora
1. Create a project at supabase.com.
2. Paste `schema.sql` into the SQL Editor and run it.
3. Copy `.env.example` to `.env` and fill in `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `SMTP_USER` (your Eventora Gmail), and `SMTP_PASS` (16-letter Gmail App Password) so numeric OTP emails send directly from Node.
   Keep `SUPABASE_SERVICE_KEY` and `SMTP_PASS` strictly on the server—never expose them in frontend code or commit `.env`.
4. With Node 22+: `npm install && npm start`
5. Open `http://localhost:3000`:
   - Unauthenticated visitors start at `/login.html` with separate **Participant** (Student with College ID / Roll No) and **Organiser** login/signup verified via numeric Email OTP.
   - The first verified Organiser (or any email in `ADMIN_EMAILS`) opens `/admin.html` and can add/remove other organisers under **Organiser Team**.
