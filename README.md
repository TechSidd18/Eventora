# Eventora
1. Create a project at supabase.com.
2. Paste `schema.sql` into the SQL Editor and run it.
3. In **Authentication → Email Templates**, add `{{ .Token }}` to **Confirm signup** and **Magic Link** templates so users receive numeric OTP codes on email.
4. Copy `.env.example` to `.env` and fill in `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, and `ADMIN_EMAILS` (comma-separated organiser emails).
   Keep `SUPABASE_SERVICE_KEY` strictly on the server—never expose it in frontend code or commit `.env`.
5. With Node 22+: `npm install && npm start`
6. Open `http://localhost:3000`:
   - Unauthenticated visitors start at `/login.html` (Sign In with password or Email OTP, or Create Account with Email OTP verification).
   - Organiser emails listed in `ADMIN_EMAILS` (or promoted in the Admin Panel) route to `/admin.html`; participants route to `/`.
