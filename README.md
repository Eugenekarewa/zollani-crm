# Zollani Tech Limited — CRM, Inventory & Operations System

A zero-dependency, offline/LAN-ready CRM, Inventory, Sales Pipeline, Billing, and IT Service Operations platform built for **Zollani Tech Limited** using Node.js (`node:sqlite` + `node:http`) and vanilla ES modules.

## Quick Start

1. Verify Node.js v22.5+ is installed:
   ```powershell
   $env:ADMIN_NAME = "CRM Owner"
   $env:ADMIN_EMAIL = "owner@example.com"
   $env:ADMIN_PASSWORD = "use-a-unique-password-at-least-12-characters"
   npm start
   ```
2. Open in your browser:
   - Local: `http://localhost:3000`
   - Office LAN (for employees on the same network): `http://<your-computer-ip>:3000`

## Onboarding Your Team

- Sign in as the **Owner / Admin** using the email and password configured in `ADMIN_EMAIL` and `ADMIN_PASSWORD`. Change the initial password using the **Password** button in the top bar.
- Open **Team & Settings** to configure company details, tax rate, and currency, and add employee accounts with role-based permissions (`admin`, `sales`, `technician`, `inventory`).

## Key Workflows Included

- **Contacts & Companies (360° CRM)**: Manage leads/customers, CSV import & export, and log calls/emails/meetings/WhatsApp notes in each contact's 360° drawer.
- **Inventory, Stock Ledger & Software Licenses**: Track physical **Hardware** (with reorder alerts and full movement ledger), **Software Licenses** (seats and renewal dates), **Services**, and **Suppliers**.
- **Sales Pipeline → Quotes → Invoices**: Kanban deal pipeline with 1-click conversion to Quotes and Invoices; issuing/paying an Invoice automatically deducts physical hardware stock inside a database transaction.
- **IT Service, Installation & Repair Tickets**: Track support/installation/repair jobs, attach spare parts directly from warehouse stock, and generate client invoices with parts + labor in one click.
- **Printable Quotes & Invoices**: Branded Zollani Tech Limited print/PDF view.

## Running Tests

```powershell
npm test
```

## Deploying to Vercel

The app uses PostgreSQL in serverless deployments; SQLite files in `data/` are local-only and are excluded from Git. Configure `DATABASE_URL`, `ADMIN_EMAIL`, and a unique `ADMIN_PASSWORD` of at least 12 characters in the Vercel project's environment variables before the first deployment. `ADMIN_NAME` and `COMPANY_EMAIL` are optional. The database schema and initial admin account are created on the first API request. Do not copy the local SQLite database or session records into the public repository.

Connect the GitHub repository to Vercel and deploy from the repository root. The static frontend is served from `public/`; API requests are handled by `api/[...path].js`.

Local database migration is not performed by deployment. Plan a separate, reviewed migration if existing business data needs to be moved; do not migrate active session records.
