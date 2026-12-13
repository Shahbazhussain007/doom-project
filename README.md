# Fikar Plus Doctor Appointment System

Patient registration/login, doctor directory, date-based token booking, estimated slot times, patient appointment history, and an admin dashboard.

## Local Docker setup
1. Copy `.env.example` to `.env` and replace every placeholder with strong unique secrets.
2. Set `ADMIN_PHONE` to the clinic owner's mobile number and `ADMIN_PASSWORD` to a strong password.
3. Run `docker compose up -d --build`.
4. Open `http://localhost:8080`.

## Admin
Admin account is created on the first database startup from `ADMIN_NAME`, `ADMIN_PHONE`, and `ADMIN_PASSWORD` in `.env`.

## Important
- The two preloaded doctors are demo entries; replace them with real, verified clinic details before public use.
- Appointment times are estimates based on the configured slot duration. Actual consultation delays can change the time.
- This initial deployment uses HTTP. Do not enter real patient/medical information until HTTPS, domain, backups, access controls, and clinic privacy/legal requirements have been configured.
- Keep `.env` private. Never commit it or share it in screenshots.
- Database data is persisted in the `fikarplus-mysql` Docker volume.