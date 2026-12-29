# Eventora
1. Create a project at supabase.com.
2. Paste `schema.sql` into the SQL Editor and run it.
3. Copy `.env.example` to `.env` and fill in `SUPABASE_URL`, `SUPABASE_SERVICE_KEY` (service_role / secret key), and `ADMIN_KEY` (organiser activation key).
   Keep `SUPABASE_SERVICE_KEY` and `ADMIN_KEY` strictly on the server—never expose them in frontend code or commit `.env`.
4. With Node 22+: `npm install && npm start`
5. Open:
   - Events page: http://localhost:3000
   - Login / Sign up page: http://localhost:3000/login.html
   - Organiser panel: http://localhost:3000/admin.html
