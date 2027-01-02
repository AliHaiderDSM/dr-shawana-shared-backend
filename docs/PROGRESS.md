# Build Progress

Build plan: `../progress/backend.md`. One phase per session; each phase ends with lint, typecheck and tests passing.

| Phase | Scope                                                                  | Status               |
| ----- | ---------------------------------------------------------------------- | -------------------- |
| B0    | Project setup and rules                                                | ✅ Done (2026-09-30) |
| B1    | Branches, staff, roles and auth                                        | ✅ Done (2026-09-30) |
| B2    | Master data: categories, products, bundles, suppliers, banks, accounts | ✅ Done (2026-09-30) |
| B3    | Inventory ledger, stock in/out and manufacturing                       | ✅ Done (2026-09-30) |
| B4    | Patients, doctors and appointments                                     | ✅ Done (2026-09-30) |
| B5    | Consultation, clinical records and prescriptions                       | ✅ Done (2026-09-30) |
| B6    | POS sales, payments and delivery                                       | ✅ Done (2026-09-30) |
| B7    | Accounts, finance, reports and dashboard KPIs                          | ✅ Done (2026-09-30) |
| B6b   | Sale returns (inspection, refunds) and product barcodes                | ✅ Done (2026-10-01) |
| B6c   | Product batches, expiry and FEFO allocation                            | ✅ Done (2026-10-05) |
| B6d   | Labelled pieces (DSM serials), label printing and scanning             | ✅ Done (2026-10-05) |
| B6e   | Main Warehouse and transfers to branches                               | ✅ Done (2026-10-05) |
| B8    | Mobile app API (patients)                                              | ⏳ Next              |
| B9    | Data migration from posSoft                                            | Not started          |
| B10   | Hardening and deployment                                               | Not started          |

---

## Fewer staff refreshes (2027-01-02)

- Live `dsm-api` had 305 restarts; pm2 logs show all of them were deploys (`SIGINT`, exit code 0), none were crashes or the 600 MB memory limit.
- Chat messages (`/patient/chats`, `/branch/chats`) no longer send the `staff` realtime ping to every dashboard; doctors already get their own chat channel. They still trigger web push.
- Web push badge checks (`staffPush.queueChanges`) run one at a time: changes made during a run cause one more run, not one per change. Tests: `push.test.ts`, `chat.test.ts`.

## Chat and push audit, phase 7 (2027-01-02)

- A patient message or a patient upload sent an Expo push, with the patient name as title, to every phone token of the doctor even when the doctor staff account was inactive or deleted. The token stayed because the app's sign-out call to forget it needs a live session. Pushes now go only to tokens of an active, not deleted staff account. Tokens are not deleted, so a reactivated doctor gets pushes again. Test: `chat.test.ts`.

## Auth and staff audit, phase 6 (2027-01-02)

- No code change was needed: the checks below passed against the current code.
- New tests in `staff.test.ts`: a branch admin cannot raise a role to branch admin or super admin, allow booking for every branch, or edit, deactivate or reset the password of another branch admin; `status`, `branchId`, `mustChangePassword` and `id` sent in a staff edit are ignored; a removed account's open session stops at once (401); the own profile edit cannot change role or branch.
- Fixed after approval: an open session of an inactive account, or of staff whose branch is inactive or deleted, now gets 401 with the same message, so the dashboard and the doctor app sign out instead of showing an error. Login of an inactive account still answers 403 "Your account is inactive". Tests: `auth.test.ts`.
- Left as is: `mustChangePassword` is enforced only by the dashboard, not the API; anyone who knows a username can lock it for 15 minutes with 10 wrong passwords (usual trade-off).

## Consultations and clinical records audit, phase 4 (2027-01-02)

- `DELETE /branch/consultations/:id` refuses a consultation with prescriptions or blood work results (409), as their `RESTRICT` foreign keys intend; before, the soft delete left them pointing at a deleted consultation. No screen uses this route today.
- Saving a consultation section locks the consultation row, so the same section sent twice at once no longer fails with "A record with the same value already exists", and the shared topic fields are not saved over each other.
- Opening a consultation and changing its status lock the appointment row first (same order as appointment edits), so two people opening the same visit get the same consultation.
- Tests: three opens at once give one consultation; three saves of a new section at once all succeed; delete refused with a prescription, allowed when empty.
- Left for approval: a section save replaces the whole section, so a form open for a long time (or the doctor app remarks, which read the section before saving) can overwrite a newer save; `previous` and `history` show a doctor the other doctors' visits of the patient; clinical records (blood work, BHRT, medical records) are not limited to the doctor's own patients on the dashboard.

## Doctors and visiting doctors audit, phase 3 (2027-01-02)

- `DELETE /branch/doctors/:id` now refuses a doctor with appointments (409 "This doctor has appointments. Set the doctor inactive instead, or remove the appointments first."), as the dashboard delete dialog says. Before, the doctor was deleted and their appointments pointed at a deleted doctor.
- Tests: delete refused with appointments and allowed without; another branch admin gets 404 on view, edit and delete; a doctor login gets 403 on editing a doctor profile.
- Left for approval (other modules or business rules): editing any appointment of an inactive doctor (or of a doctor no longer visiting, in another branch) fails, because `appointmentsService.update` always calls `lockBookable`; removing a visiting doctor or changing a stay does not check the appointments already booked in other branches.

## Patient app uploads: 5 MB per file (2027-01-02)

- `POST /patient/documents` takes at most 5 MB per file (was 10 MB); a larger file gets 413 "Each file must be 5 MB or smaller". `documentsUpload` takes the size as a third argument; every other route keeps 10 MB.
- Mobile app: uploads of two or more files build the multipart body from the file bytes, because Expo's `fetch` cannot send `{ uri }` form parts (it failed before sending and showed "Could not reach the clinic server"). The file check names the file and its exact size, and `/app/login` counts as a login call, so a wrong password shows the real message instead of "Your session has ended".
- Uploaded file names are read as UTF-8 (`defParamCharset: 'utf8'` in `lib/upload.ts`, every upload route), so names like "Don’t cry.pdf" stay as typed; before, multer read them as Latin-1 ("Donât cry.pdf"). Files saved before this keep their old name.

## Patients module audit, phase 2 (2027-01-02)

- `DELETE /branch/patients/:id` now also refuses a patient with sales (409 "This patient has sales. Remove the sales first."), as the dashboard delete dialog says. Before, only appointments were checked, and deleting the patient left their sales pointing at a deleted patient.
- Tests: the patient options test expects `patientNo`; the sales test checks that a patient with a sale cannot be deleted and can be once the sale is gone.
- Left for approval (other modules): `GET /patient/prescriptions/:id` gives the patient the prescription `notes` while `patient-app.test` expects none; the `patient-links` test does not expect `patientNo`; `phone_normalized` partial search has no trigram index.

## Appointments module audit, phase 1 (2027-01-01)

- Changing the patient of an appointment now moves the visit's consultation, prescriptions, blood work results and medical records to the new patient, in the same transaction (before, they stayed with the old patient). An appointment with repeat visits keeps its patient (409).
- `GET /branch/appointments/summary` takes `patientNo` and `createdOn`, so the summary cards match the list with the Patient ID and Booked on filters.
- `appointmentsService.list` uses the same filter function as the all-branches and other-branches lists (`applyOverviewFilters`), and the three lists look up staff names with one query (`staffNames`) instead of two.
- Tests: doctors and other-branch staff get 404 on edit, status, payment and delete of an appointment they cannot see; summary filters; patient change moving the visit records; a first appointment with repeats keeps its patient.

## GRN line whose labelled pieces left the warehouse (2027-01-01)

- Removing a stock-in line (delete, or a GRN edit that changes its qty or batch) now first checks whether its labelled pieces are in another branch. If so it answers 409 with where they are (for example "17 in stock at Al-Latif Center, 1 sold at Al-Latif Center") and changes nothing. Before, it said "Its stock already carries labels", and when only some pieces had left it could reverse the whole line.
- Unit cost, dates and note of such a line can still be edited.
- Test in `stock-in-edits.test.ts`.

## Sales list: new or repeat sale (2027-01-01)

- `GET /branch/sales` takes `customerType`: `new` = the first sale of the patient (no earlier sale in any branch, by sale date then entry time), `repeat` = the patient had an earlier sale. Deleted sales and cancelled or returned orders are not counted as earlier sales.
- Test in `sales.test.ts`.

## Sidebar discount badge: waiting only (2027-01-01)

- The branch Discount Requests badge in `GET /branch/badges` counts only requests waiting for a decision (`pending`). Approved requests not used yet are no longer counted.
- Test in `push.test.ts`.

## Patient list: registration date filter (2027-01-01)

- `GET /branch/patients` takes `from`/`to`: the day the patient was registered (`created_at` in Pakistan time). The dashboard Customers page opens on the current month.
- Test in `patients.test.ts`.

## App uploads notify one doctor (2026-12-31)

- When a patient uploads a medical record or imaging from the app (`POST /patient/documents`), the chat notice ("Uploaded new medical records.") and the doctor push go only to the doctor of the visit the record is linked to (`targetVisit`), else the doctor of the latest non-cancelled appointment. Before, every doctor the patient had chatted with or seen got them.
- The patient can still chat with each doctor as before.
- Test in `patient-app.test.ts`.

## Follow-ups: lab results uploaded (2026-12-30)

- `GET /branch/prescriptions/follow-ups` rows carry `labResultsUploaded`: the latest Clinical Remarks (`clinical_assessment` of the latest consultation in that branch) have Labs ordered in the Treatment plan and the patient has a medical record (type `medical_record`, not imaging, any branch, by the patient or staff) created after that consultation was saved.
- Test in `prescriptions.test.ts`.

## Returns: labelled products sold without a label, and the expired reason (2026-12-30)

- `GET /branch/returns/sale/:saleId/returnable` gives `unlabelled` per product: how many can come back without a label (returnable minus the labels still sold on the sale; everything for a product without labels). Old sales whose labelled products were sold without labels (posSoft imports) can now be returned by quantity; a return line may mix labelled pieces and an unlabelled remainder.
- The same rule applies to exchanges (`exchangeable.unlabelled`).
- Return reason `expired` is offered again for new returns (the product expired with the patient). Direct replacements still do not take it.
- Test in `exchanges.test.ts`.

## Exchanges of online orders (2026-12-30)

- Tables `sale_exchanges` and `sale_exchange_items` (direction `returned` / `given`), migration `1797003400000-SaleExchanges`; `sale_return_reason` gains `exchange`.
- `exchangesService` (src/modules/returns/exchanges.service.ts): only dispatched online orders (not cancelled, not in a direct-online region). Returned pieces are valued at the price paid (`returnable.unitPrice`), new products at their current price (`salesService.priceProducts`). Labelled pieces sent back need their labels (from the labels sold on the sale).
- Money: transfer = min(returned, given); extra = given - returned (the patient pays, `extraPayment` required); cash back = returned - given when `refundDifference`. Approval makes the return (refund = transfer + cash back, from `accountSheetId`) and the new sale (payments transfer, approved at once, + extra, waiting for the payment approver). If the price of the new products changed since the request, approval asks to make it again.
- `salesService.create` and `returnsService.create` accept a manager so the approval runs in one transaction; `salesService.create` takes `preApprovedPayments`.
- Badge `exchanges`: waiting exchanges (every branch for the Super Admin, the branch's own for staff).
- Tests in `exchanges.test.ts`.

## Appointment type filter; Accountant gets the appointment payment filters (2026-12-30)

- `GET /branch/reports/appointments` and `GET /branch/reports/appointment-payments` take `appointmentType=main|repeat`. `main` is `repeat_no IS NULL`, `repeat` is a repeat visit (APP#n.1, …).
- `GET /branch/reports/appointment-payments/filters` now allows Accountant as well as Payments & Sales, so the Doctor and Account filters list every branch for them.
- Tests in `reports.test.ts`.

## Booked today: online sales under the dispatch branch (2026-12-30)

- `GET /branch/dashboard/booked-today`: online sales count under the dispatch branch (Al-Latif Center), which is now a row of the all-branches view (listed last); clinic branch rows count only their office sales. Test: `reports.test.ts`.

## Prescription catalog dose locked for every role (2026-12-30)

- `POST/PATCH /branch/prescriptions`: the catalog dose and instructions lock now applies to every role, not only doctors (`catalogLockedItems`). Custom items are unchanged. Test: `prescriptions.test.ts`.

## Plans of treatment: imaging, and plan medicines in the patient medicines list (2026-12-30)

- A plan item can be imaging (catalog category `imaging`, item `kind: imaging`). `GET /doctor/plan-options` returns `imaging`; `POST /doctor/patients/:id/plans` and `PUT /doctor/plans/:id` accept imaging ids. The patient (`GET /patient/treatment-plans`) and the dashboard (`GET /branch/patients/:id/treatment-plans`) get `imaging[]`. Push and chat note "Added imaging to your plan." / "Updated your imaging.".
- `GET /patient/medicines` (and the doctor app patient medicines) also list the medicines of each plan of treatment: entries carry `key`, `source` (`prescription` or `plan`), `planId`; plan entries have `prescriptionId`/`prescriptionNo` null and the BHRT how-to-use as item `instructions`. Test: `doctor-app.test.ts`.

## Patient flags Bitter and Overseas; follow-ups treatment filter takes every Other item (2026-12-30)

- Migration `BitterOverseasFlags`: consultation category accepts `bitter` and `overseas` (`POST /branch/consultations/:id/category`), and Follow-up Patients `flag=category:bitter` / `category:overseas`.
- Follow-ups `treatment` also takes `labs_ordered`, `imaging_ordered` and `lifestyle_counseling` (every Treatment plan item). Tests: `consultations.test.ts`, `prescriptions.test.ts`.

## Patient requests: reply push and message history (2026-12-29)

- Migration `RequestEventMessage`: `patient_request_events.message` (text). Backfilled with the patient message on `submitted` steps and the current reply on the step that saved it.
- Each history step returns `message`. A new reply pushes the patient app (`type: request`, `requestId`); for `ask_doctor` it comes from Dr. Shawana Mufti. Test: `patient-app.test.ts`.

## posSoft previous prescriptions import (2026-12-29)

- `npm run import:possoft-previous-prescriptions -- --file <dump.sql> [--dry-run]` (`import-previous-prescriptions.ts`): brings across posSoft's old "Previous Prescription" form (`prescriptions_previous`, about 540 active rows from Oct 2025 to Jan 2026), which the earlier imports never read. Rows become prescriptions with `templateVersion: previous` and items per ticked checkbox. Insert only, one transaction, idempotent; doctors and patients are matched, never created. Details in `docs/POSSOFT_IMPORT.md`. Test: `possoft-previous-prescriptions.test.ts`.

## Ask Dr. Shawana requests (2026-12-28)

- Migration `AskDoctorRequests`: request category `ask_doctor`, and `branches.doctor_questions` (one branch at most, partial unique index); the migration turns it on for the branch with code `DRS`. `PATCH /admin/branches/:id` `doctorQuestions: true` moves it to that branch (409 for a non-clinic branch).
- `POST /patient/requests` with `category: ask_doctor` goes to that branch (422 when none is set), not the patient's home branch. Staff see an `ask_doctor` request only in that branch or as Super Admin, also when they work across branches (list, detail, update; others get 404). Test: `patient-app.test.ts`.

## Follow-ups: treatment filter takes Referred to specialist (2026-12-29)

- `GET /branch/prescriptions/follow-ups?treatment=referred_to_specialist` (Super Admin): patients whose latest Clinical Remarks tick Referred to specialist. Other "Other" plan items are still refused. Test: `prescriptions.test.ts`.

## Appointment report Entered By; follow-ups by last visit type (2026-12-29)

- `GET /branch/reports/appointments`: Entered By column (staff name, or the posSoft entry name) and `enteredBy` filter (same name matching as the appointment list). `GET /branch/reports/appointments/filters` lists the names (every branch for Accountant, Payments & Sales and Super Admin without branchId). The entry-name SQL now lives in `appointments/entry-names.ts`.
- `GET /branch/prescriptions/follow-ups?lastVisitType=new|followup`: type of the latest completed appointment (the Last visit). Tests: `reports.test.ts`, `prescriptions.test.ts`.

## Audit log page (2026-12-29)

- `GET /admin/audit-logs` (Super Admin): every audit_logs entry with the staff member, role, branch, IP, saved before/after values and a `label` (number or name of the record). Filters: `tab` (all, chats, appointments, clinical, sales, inventory, finance, people, other), `entity`, `action`, `actorId`, `branchId`, `from`/`to` (Pakistan dates), `search` (record id, number or name); sort `createdAt`.
- `GET /admin/audit-logs/filters`: the records, actions and staff found in the log.
- New platform permission module `auditLogs` (Super Admin only). Test: `audit.test.ts`.

## Appointments report across branches for Accountant and Payments & Sales (2026-12-29)

- `GET /branch/reports/appointments`: Accountant and Payments & Sales see every branch by default and may pass `?branchId=` (as Super Admin). Branch Admin stays on their branch. Test: `reports.test.ts`.

## Patient activity: appointment payment and branch (2026-12-29)

- `GET /admin/patient-activity/{patientId}` and `/branch/patient-activity/{patientId}`: each appointment has `branchId` and `received` (sum of its payments). Test: `consultations.test.ts`.

## Doctor sale report: Entered By (2026-12-29)

- `GET /branch/reports/doctor-sales` has an `Entered By` column (staff who entered the sale) and a `createdBy` filter.
- `GET /branch/reports/doctor-sales/filters` lists the staff who entered sales in the branch (every branch without `branchId`), for Branch Admin, Accountant, Doctor and Super Admin. Test: `reports.test.ts`.

## Doctors cannot change catalog doses (2026-12-29)

- On `POST /branch/prescriptions` and `PATCH /:id` from a doctor, a catalog item's `dose` and `instructions` from the request are ignored: a new item takes the catalog defaults, an item already on the prescription keeps its saved values. Other roles can still override them; items outside the catalog are unchanged. Test in `prescriptions.test.ts`.

## Patient Requests category filter (2026-12-28)

- `GET /branch/patient-requests` takes `category` (one request category, `ask_doctor` too; 400 for an unknown one). An empty `branchId=` is accepted and means every branch the viewer may see (the dashboard sends it so the selected branch is not added). The Super Admin opens and replies to Ask Dr. Shawana requests with it. Test in `patient-app.test.ts`.

## Follow-up Patients: All patients by appointment date (2026-12-28)

- With `patients=all`, `visitFrom`/`visitTo` filter on the appointment date instead of the last visit: every patient with an appointment in the range (booked, completed or cancelled; of that doctor for a doctor list) shows, the same patients as All Appointments for that range. Patients without a prescription show from that appointment, even a cancelled or upcoming one. Rows carry `rangeAppointment` (latest appointment in the range). The other modes keep the last visit filter. Test in `prescriptions.test.ts`.

## Follow-up Patients last visit from appointments (2026-12-28)

- Follow-up rows carry `lastVisit`: the date of the patient's latest completed appointment in the branch (with that doctor when the list is one doctor's), falling back to the prescription or appointment `date` when there is none. `visitFrom`, `visitTo` and `sort=date` now use it instead of the latest prescription date. Test in `prescriptions.test.ts`.

## ERT and TRT optional in Clinical Remarks (2026-12-28)

- A follow up visit no longer requires an ERT and a TRT option in `treatmentPlan`; every therapy in the treatment plan is optional. The menopause stage (every visit) and Treatment Affordability (follow up) stay required. Test in `consultations.test.ts`.

## Follow-up Patients doctor filter matches the doctor's own list (2026-12-28)

- With `doctorId` on `GET /branch/prescriptions/follow-ups` the list is built from that doctor's own prescriptions, the same way a doctor sees it: the latest prescription of that doctor per patient, and New = an appointment with that doctor and no prescription from that doctor yet. Before, the filter ran after the latest prescription of any doctor, so a patient whose newest prescription was from another doctor or branch dropped out. Test in `prescriptions.test.ts`.

## Patient Chats tags per doctor (2026-12-28)

- `GET /admin/chats/overview?doctorId=` lists only the tags that doctor created on patients of their chats, and `GET /admin/chats?tag=&doctorId=` matches only that doctor's own tag. Without `doctorId` it stays every same-named tag together. Test in `chat.test.ts`.

## Super Admin replies in patient chats and filters by tag (2026-12-28)

- `POST /admin/chats/:conversationId/messages`: the Super Admin replies as the doctor of the chat (patient sees the doctor, gets a push; audit `create` / `chat_message`). Messages read by staff carry `fromAdmin`; the Super Admin view also carries `mine`. Patient routes are unchanged. `GET /admin/chats?tag=` filters by patient tag (`appointment_tag_links.patient_id`, matched by tag name across doctors and branches); the overview lists the tags with chat counts. Test: `chat.test.ts`.

## Super Admin reads every patient chat (2026-12-28)

- New read-only routes for the Super Admin: `GET /admin/chats/overview`, `GET /admin/chats` (search, doctor, awaiting reply, paged), `GET /admin/chats/:conversationId/messages` and its file link. Reading never marks a chat read for the doctor and shows the full history; opening a chat writes an audit row (`view`, `chat_conversation`). Other roles get 403. Test: `chat.test.ts`.

## Early dispatch follows the batch everywhere (2026-12-28)

- Allowing or stopping early dispatch now updates the same batch number of the product in every branch (Main Warehouse product and its copies). A branch batch created later by a transfer inherits it. Unlabelled stock (FEFO allocation) takes an allowed batch first. Test: `transfers.test.ts`.

## Sales list stays inside the own branch (2026-12-28)

- `GET /branch/sales?branchId=<other branch>` let a Branch Admin or Accountant read another branch's sales, unlike the sale detail routes and BUSINESS_FLOW (Branch Admin is limited to their branch). Only the roles that see every branch sale (Warehouse Keeper, Payments & Sales, or staff with `canBookAllBranches`) may read another branch now; others get 403. Test: `transfers.test.ts`.

## All patient flags on Follow-up Patients (2026-12-28)

- `GET /branch/prescriptions/follow-ups?flag=category:<celebrity, male_patient, transgender, cancer_survivor, medical_professional, vip, complex_case, challenging>` matches the latest consultation's flag; `patient.flags.category` is returned. Test: `prescriptions.test.ts`.
- Dashboard: the Patient flag filter lists every Patient Flags option, and the Patient flags column shows the category badge.

## Required clinical fields and None complaint (2026-12-28)

- Menopause stage has a new option Other clinical diagnoses (`other_diagnoses`). When ticked, Other clinical diagnoses (`diagnoses`) is required (dashboard form and staff saves). Follow-up Patients: picking it in the Menopause stage filter shows an "Other clinical diagnosis" filter (`diagnosis`, super admin only). The stage filter also matches older remarks with any Other clinical diagnosis ticked, so no data change is needed. Tests: `consultations.test.ts`, `prescriptions.test.ts`.

- Dashboard consultation saves (`PUT /branch/consultations/:id/sections/:key`, `staffForm`): Menopause stage is always required; on a follow up visit ERT and TRT in the treatment plan and Treatment Affordability (Patient Flags, checked when Basic info is saved) are required. Patient app, patient links and the doctor app remarks save skip these rules. Complaints have a new `no_complaints` (None) option that cannot be combined. Test: `consultations.test.ts`.
- Dashboard: red stars on Menopause stage, on ERT and TRT (follow up) and on Treatment Affordability (follow up); the form shows the errors before saving; Complaints end with None.
- Note: `patient-links.test.ts` "creates a signed link" fails on an extra `patientNo` in the history patient; not related to this change.

## Early dispatch of a newer batch (2026-12-28)

- Migration `BatchEarlyDispatch`: `product_batches.early_dispatch_at` / `early_dispatch_by`.
- `PUT /admin/inventory/batches/:batchId/early-dispatch` `{allow}`, super admin only, audited (`allow_early_dispatch` / `stop_early_dispatch`). While allowed, labels of the batch are not blocked by older batches still in stock (sales, Dispatch, stock outs, replacements; the label lookup shows no "goes first" batch). Batch list and detail return `earlyDispatch`. Test: `serials.test.ts`.
- Dashboard batch detail: super admin button "Allow early dispatch" / "Stop early dispatch" with a confirm; an "Early dispatch" badge in the batch list and detail.
- Note: two `batches.test.ts` checks fail since 2026-12-28 because their batch (expiry 2027-03-01) is now within 90 days; not related to this change.

## New patients on Follow-up Patients (2026-12-27)

- `GET /branch/prescriptions/follow-ups?patients=` `prescribed` (default, as before), `new` or `all`. `new` lists patients with a non-cancelled appointment up to today but no prescription yet (in the branch, or for a doctor: no prescription of theirs, own appointments only). Their row uses the latest such appointment as `date`, and `prescriptionId`, `prescriptionNo` and `followupDate` are null. `followup=with_date` does not hide them. Test: `prescriptions.test.ts`.
- Dashboard Follow-up Patients: one dropdown "With follow up date" (default) / "No follow up date" / "New (no prescription)" / "All patients" (everyone, sends `patients=all&followup=all`), for every role. The follow up date range and status filters hide for New and All patients; new rows show a "No prescription yet" badge and no Print action.

## Clinical Remarks filters on Follow-up Patients (2026-12-27)

- `GET /branch/prescriptions/follow-ups`: `menopauseStage`, `menopauseType`, `complaint`, `adherence`, `progress` and `treatment` filter by the latest Clinical Remarks (`clinical_assessment`) of the patient in the branch. Other clinical diagnoses and the Other group of the treatment plan are not filters. Super admin only; other roles get 403. The option lists are exported from `section-schemas.ts` and shared with the form schema. Test: `prescriptions.test.ts`.
- Dashboard Follow-up Patients: six searchable filters (Menopause stage, Menopause type, Complaint, Treatment adherence, Clinical progress, Treatment plan), shown only to the super admin. Labels come from `consultations/clinical-fields.ts`.

## Follow-up Patients without a follow up date (2026-12-27)

- `GET /branch/prescriptions/follow-ups?followup=` `with_date` (default, as before), `no_date` or `all`; `followupDate` is null for rows without one and sorts last. Test: `prescriptions.test.ts`.
- Dashboard Follow-up Patients: new filter "With follow up date" (default) / "No follow up date" / "All patients". The Upcoming / Overdue status filter shows only with the default; rows without a date show a "No follow up date" badge.

## Follow-up patient detail page (2026-12-27)

- `GET /branch/patient-activity/:patientId` (`prescriptions.view` or `appointments.view`): a patient's appointments and sales in this branch, same shape as the super admin activity; a doctor sees only their own appointments. Test: `consultations.test.ts`.
- Dashboard Follow-up Patients: a row click opens `/follow-ups/patients/:patientId` for every role (super admin: every branch through `/admin/patient-activity`; others: this branch). The appointments table there has no category chips. The patient name opens the patient profile. The Next appointment column and the next appointment date and "Any appointment" filters are removed. The shared view is `prescriptions/patient-activity-details.tsx`, so the Patient activity page can be removed later without breaking it.

## "You:" on the last message in chat lists (2026-12-26)

- Migration `ChatLastMessageSender` adds `chat_conversations.last_message_sender` (`patient` or `doctor`, CHECK), filled from each chat's latest message; every send stores it.
- `lastMessageMine` (true when the reader sent the last message) on `GET /app/chats/doctors`, `GET /branch/chats`, `GET /doctor/home` chats and the doctor app patients list. Test: `chat.test.ts`.
- Doctor app (Messages, Home), patient app Chats and dashboard Messages show "You: " before the preview of your own last message, and "You deleted this message" for your own deleted one; the other person's message shows as before.

## Last visit date filter on Follow-up Patients (2026-12-26)

- `GET /branch/prescriptions/follow-ups` takes `visitFrom` / `visitTo` on the last visit (date of the latest prescription). Dashboard: "Any last visit date" picker with quick ranges; the appointment one is now labelled "Any next appointment date" (it filters the next booked appointment, so Not booked rows never match it). Test: `prescriptions.test.ts`.

## Patients seen card on Appointments (2026-12-26)

- `GET /branch/appointments/summary` (and the admin one) also returns `patientsSeen`: different patients among the filtered appointments, repeats included, each patient once. Dashboard Appointments shows it as a fourth card. Test: `appointment-repeats.test.ts`.

## Patient flag filter on Follow-up Patients (2026-12-26)

- `GET /branch/prescriptions/follow-ups?flag=` filters by the patient flags of the latest consultation in the branch (Loyal Patient, Financial Assistance any or per level, each affordability, each Unable to Afford item); rows carry `patient.flags`. Test: `prescriptions.test.ts`.
- Dashboard Follow-up Patients: "Any patient flag" filter with the main flags (Loyal Patient, Financial Assistance, No Budget Constraints, Limited Budget, Unable to Afford); choosing Financial Assistance or Unable to Afford shows a second filter with its levels or items. Plus a Patient flags column. Labels live in `consultations/patient-flag-options.ts`, shared with the consultation screen.

## Patient flags on the consultation (2026-12-26)

- Migration `ConsultationPatientFlags` adds `consultations.loyal_patient`, `affordability`, `unaffordable_item` and `financial_assistance` with CHECK constraints (`unaffordable_item` only with `unable_to_afford`).
- `PATCH /branch/consultations/:id/flags` sets them; consultations return `flags`. Test: `consultations.test.ts`.
- Dashboard consultation (Basic information): the "Patient Flags" row has Loyal Patient next to the eight flag chips (Celebrity, Male Patient, Transgender, Cancer Survivor, Medical Professional, VIP, Complex Cases, Challenging); the Treatment Affordability section has the affordability chips and, below them, Financial Assistance Eligible; Treatment Affordability chips (No Budget Constraints, Limited Budget, Unable to Afford), where Unable to Afford opens four radio options (Medication, Follow-up Appointment, Skincare, Supplements). Financial Assistance Eligible opens 25% Off, 50% Off and 100% Eligible (Complimentary). Every click saves at once.

## Appointment date filter on Follow-up Patients, chat filter chips in the doctor app (2026-12-24)

- `GET /branch/prescriptions/follow-ups` gets `appointmentFrom` / `appointmentTo` on the next appointment date. Dashboard Follow-up Patients has an "Any appointment date" picker next to the follow up date one; both pickers have quick ranges (Today, This/Next/Last week, This/Next/Last month; weeks start on Monday). `DateRangePicker` and `DateRangeFilter` take `presets`.
- Doctor app Messages: WhatsApp Business style chips above the chats: All, Unread (with count) and one chip per doctor tag (colour dot). They filter the list on the phone; the Archived row hides while a filter is on.

## Top products: every product for Day, list fills the card (2026-12-24)

- `GET /branch/dashboard/top-products?range=today` no longer stops at six; it lists every product sold that day or day range, like month and year.
- Dashboard Top products card: the list fills the card's full height (at least 18rem) and scrolls only when it is longer, on Day, Month and Year.

## Follow-up Patients: appointment, app and last message filters (2026-12-24)

- `GET /branch/prescriptions/follow-ups` gets `appointment` (booked / not_booked / visited), `app` (active / invited / not_invited / disabled, same rule as the App column of appointments) and `lastMessage` (today / week / month / older / never) filters, and sort `lastMessageAt`. Rows carry `patient.app` and `patient.lastMessageAt` (the patient's latest chat message to any doctor; record-upload notices are not counted). The app status SQL is shared through `appStatusSql` in `patient-app/app-access.ts`.
- Dashboard Follow-up Patients: App and Last message columns; Appointment, App and Last message filters. The Status filter keeps Upcoming / Overdue / All follow ups (booked / not booked / done moved to the Appointment filter; old `state` values still work in the API). Test: `prescriptions.test.ts`.

## Doctor deletes own messages for everyone (2026-12-24)

- Migration `ChatMessageDelete` adds `chat_messages.deleted_at`.
- `DELETE /branch/chats/:conversationId/messages/:messageId` (doctor only) deletes one of the doctor's own messages for both sides, like WhatsApp "Delete for everyone". Patient messages give 403, meeting cards 409 (cancel the meeting instead); a repeat returns the same result. The row stays in the DB and its old text and file name go to `audit_logs` (`chat_message`, `delete`).
- Every message now has `deleted`; a deleted one has no body, file, reply, plan or meeting. A quote of a deleted message has `deleted: true` and no text. A deleted message cannot be replied to, its file link is 404 and it leaves the shared files list. If it was the last message, the chat list shows "This message was deleted". Both sides get a realtime ping.
- Doctor app: long press a message for Reply / Delete for everyone (own messages only), then a confirm. Both apps show "This message was deleted" (doctor's own: "You deleted this message") with a ban icon. Dashboard: a hover trash button on own messages with a confirm. Test: `chat.test.ts`.

## Doctor chats can no longer be deleted (2026-12-24)

- `DELETE /branch/chats/:conversationId` and the "Delete chat" option in the doctor app are removed; archive is the way to hide a chat. Chats deleted earlier keep their old messages hidden from the doctor (`doctor_cleared_at` stays). Test: `chat.test.ts`.

## Pin, archive and mark unread for doctor chats (2026-12-24)

- Migration `DoctorChatOrganize`: `chat_conversations.doctor_pinned_at`, `doctor_archived_at`, `doctor_marked_unread`.
- `PATCH /branch/chats/:conversationId` (doctor only) pins (up to 3, newest pin on top), archives (also unpins) and marks a chat unread or read, like WhatsApp. Archived chats stay archived when a new message comes and are left out of the unread totals. `GET /branch/chats` and `/doctor/patients` carry the flags.
- Dashboard Patient Messages: chat options menu on each row, pin icon, unread dot, and an "Archived" row that opens the archived list. Doctor app: long press opens Pin, Archive and Mark as unread; "Archived" opens its own screen.
- Test: `chat.test.ts`.

## Google Meet audit fixes (2026-12-23)

- A meeting started from an appointment is closed (status `cancelled`, running call ended, `audit_logs` cancel row) when that appointment is cancelled, deleted, or changed to another patient, doctor, date or to a physical visit. The patient can no longer get its link, and the doctor's next join makes a new one.
- The appointment join takes a per-appointment advisory lock, so two joins at the same moment (double click, app and dashboard) make one Google space and one chat card. It also reuses a meeting only from the current patient and doctor chat.
- `spaces.create` answers are accepted only when `meetingUri` starts with `https://meet.google.com/`.
- Test: `chat-meetings.test.ts` (same-moment joins, cancel, change to physical, delete).

## Join the video meeting of an online appointment (2026-12-23)

- Migration `AppointmentMeetings`: `chat_meetings.appointment_id` (FK appointments, set null on delete, index).
- `POST /branch/chats/appointments/:appointmentId/join` (doctor only): on the day of the doctor's own online appointment, the first join creates a Google Meet link that starts now and lasts the appointment length (at least 30 minutes), posts a meeting card in the patient chat with a push ("Your doctor has started the video consultation"), and returns the link. Later joins return the same link while its window is open. Physical, cancelled or other-day appointments answer 409. Test: `chat-meetings.test.ts`.
- Dashboard appointment detail and the doctor app appointment screen show "Join meeting" for the doctor on online appointments.

## Replacements sent by courier from the Dispatch Department (2026-12-23)

- Migration `ReplacementSender`: `sale_replacements.sender_branch_id` (FK branches, index).
- When a branch replacement is created with `courier: true` (return or direct replacement of an office sale), the Dispatch Department sends it: the replacement shows in the Dispatch Department's list and "To send" badge (push included), and only the dispatcher can send it, scanning labels from the Dispatch Department stock. The sale's products are matched to the department's products by `origin_product_id`; a product the department does not stock answers 422 at creation. Online orders answer 400 because the department already sends them. Without an active Dispatch Department it answers 422.
- An online sale without a fulfilment branch (imported from posSoft before the Dispatch Department existed) also gets the Dispatch Department as sender, so its replacement is sent by the dispatcher and not by the selling branch.
- The replacement DTO has `courier`, `senderBranchId` (the branch whose stock sends it) and `senderBranchName`. Test: `replacements.test.ts`.

## Replacements of old sales with labelled stock (2026-12-23)

- A posSoft-imported sale can hold an unlabelled copy of a product while the branch stock and its DSM labels sit on a labelled copy with the same `origin_product_id` (for example two "Estradiol 1.0" in Multan). Sending a replacement now uses that labelled copy (`labelledTwins` in `src/modules/sales/fulfilment.ts`) when there is exactly one, so its labels are accepted and its stock goes down. Test: `replacements.test.ts`.

## Video consultations through Google Meet (2026-12-23)

- Migration `ChatMeetings`: table `chat_meetings` (conversation, `starts_at`, `ends_at`, `status` scheduled/cancelled, Google `space_name`, `meeting_uri`, created/cancelled by; RLS on) and `chat_messages.meeting_id`; message `kind` now also allows `meeting`.
- The doctor schedules a video consultation from the patient chat (`POST /branch/chats/:conversationId/meetings`). The backend creates a Google Meet space through the clinic Google account (`src/lib/google-meet.ts`, Meet REST API `spaces.create`, `accessType: OPEN` so the patient enters without knocking), saves it, posts a meeting card in the chat and sends the patient a push. Moving (`PUT`) keeps the same link and posts a new card; cancelling (`DELETE`) ends a running call and posts a card. Every card shows the meeting as it is now.
- The link is never in a message. The patient and the doctor get it from the join endpoints, which check that the meeting belongs to their chat, is not cancelled and is inside the window (15 minutes before the start to 30 minutes after the end). Create, move, cancel and every join are written to `audit_logs` (entity `chat_meeting`).
- Setup: `GOOGLE_MEET_CLIENT_ID`, `GOOGLE_MEET_CLIENT_SECRET`, `GOOGLE_MEET_REFRESH_TOKEN` (refresh token of the clinic Google account from the OAuth Playground, scope `meetings.space.created`; it covers create and end, so `meetings.space.settings` is not needed). Without them scheduling answers 422. While the Google app is in Testing mode the refresh token lasts 7 days.
- Test: `chat-meetings.test.ts` (Google is faked).

## Follow up date from the app, and deleting a chat (2026-12-22)

- Migration `FollowupChangeAndChatClear`: `prescriptions.followup_changed_at / _by / _via` (`dashboard` or `app`) and `chat_conversations.doctor_cleared_at`.
- Changing `followupDate` on an existing prescription records who changed it, when, and from where. The dashboard (`PATCH /branch/prescriptions/:id`) counts as `dashboard`; the doctor app's `PUT /doctor/prescriptions/:id/follow-up` (own prescriptions only, not before the prescription date) counts as `app`. Prescriptions, follow-up rows and the doctor's patient file return `followupChange`.
- `DELETE /branch/chats/:conversationId` (doctor only) deletes the chat for the doctor, like WhatsApp: it leaves the chat list, the home and the patient row's last message, and its messages are hidden from the doctor. The patient keeps every message and no file is removed. A new message brings the chat back with only the new messages.

## posSoft raw-material import (2026-11-24)

- `npm run import:possoft-materials -- --file <dump.sql> [--branch <code>] [--dry-run]` brings posSoft's raw-material data (categories, materials with min / bare-min thresholds, stock in, and material out to the pharmacy lab) into the main warehouse (`MAINWH`) by default, or into `--branch <code>`. `mat_minimum` → `minimum`, `mat_bear_minimum` → `bare_minimum`; stock in → `material_receipts` + `material_in` movements; material out → `pharmacy_lab` `material_batches` + items + `material_out_to_lab` movements (out rows sharing a batch number are merged). Deleted rows are soft-deleted so movements resolve. Idempotent (deterministic ids + ON CONFLICT). Real export: ~6 categories, 143 materials, 191 stock-in, 63 out batches, 554 out lines.
- **Recipes, finished goods and no Production (2026-11-24):** the material import now also brings posSoft's product recipes (`product_recipe` → `product_recipes` + `recipe_items`, qty blank, product matched by name) and finished goods (`materials_out` with `mat_out_status = 'Finished Product'` → standalone `finished_product` batches with their consumed materials and the produced product/qty from `stocks_in`). posSoft has no separate production step (the Finished-Product material-out is the production), so the `RelaxFinishedBatchLink` migration drops the lab-batch requirement on finished batches, and the dashboard's **Production** menu item and route were removed. The pharmacy-lab batch loop now also filters the header by `mat_out_status = 'Pharmacy Lab'` so finished-product out no longer leaks into Material Out to Lab. Real export: ~21 recipes, 13 finished-product batches.
- **Material values now match posSoft and the report matches its layout (2026-11-24):** the import counts material out only from `materials_out_details` with `mat_out_status = 'Pharmacy Lab'` and treats `close='1' AND status='1'` as active (posSoft's own report filter), so In/Out/Remaining match posSoft (verified: Glycerine 29,475 / 12,666 / 16,809). The import is now replace-on-run (clears the branch's material rows first — briefly disabling the `TRG_material_movements_append_only` trigger for the delete — then re-inserts), so re-running applies corrections. The dashboard material report (`manufacturing-reports.tsx`) was rebuilt to posSoft's columns (Sr No., Material Name, Material In, Material Out, Remaining, Action) with client pagination, and rows turn yellow (`bg-warning-soft`) at minimum and red (`bg-destructive-soft`) below the bare minimum. A Sr No. column (newest first) was added to Materials, Material Categories and Material Out to Lab, with those lists defaulting to newest-first.
- The `warehouse_keeper` role was given the raw-material module (`materials`, `materialCategories`, `labTransfers`, `materialReport` + `dashboard`) in `src/lib/permissions.ts`, so the warehouse keeper (Naseer, MAINWH) sees Materials, Material Categories, Material Out to Lab and the Material Report with its low-stock warning. The dashboard menu is permission-gated, so these screens appear automatically after re-login.
- Manufacturing is now warehouse/lab-only: the seven `MANUFACTURING_MODULES` (materials, materialCategories, recipes, labTransfers, production, finishedGoods, materialReport) were removed from `branch_admin` and `accountant` (they now get `CLINIC_BRANCH_MODULES`), so a clinic/dispatch branch admin no longer sees the material module. It remains for `super_admin`, `pharmacy`, `store_keeper` and `warehouse_keeper`. `manufacturing.test.ts` was updated to drive material/lab/report calls with the keeper, pharmacy and super-admin actors instead of the branch admin.
- The low-stock **warning already exists** in the material report (`manufacturing-reports.service.ts` `alertFor`): store closing below `minimum` → `minimum` (yellow), below `bare_minimum` → `bare_minimum` (red). No report change was needed — the colours appear once the data is imported. Code: `import-materials.ts`. Test: `possoft-materials.test.ts`. Docs: `docs/POSSOFT_IMPORT.md`.

## posSoft appointment re-sync (2026-11-25)

- The delta is add-only, so appointments that posSoft **reschedules or edits** after a dump are not synced, and the heuristic (patient + doctor + date + time) can both miss a changed appointment and false-skip a genuinely new one. Appointments now carry the posSoft id in `appointments.source_app_id` (`AppointmentSourceRef` migration, unique where not null), which the clinical import sets on every appointment it creates.
- `npm run resync:possoft-appointments -- --old <old.sql> --file <new.sql> [--dry-run]` makes the appointments match posSoft exactly: it back-fills `source_app_id` on already-imported appointments (matching them to the old dump by resolved patient + doctor + date + time), then upserts from the fresh dump by `source_app_id` — updating a rescheduled/edited appointment's date, time, status, mode, visit type, fee, remark and patient, and creating (with payments) any appointment that is still missing. Idempotent. Code: `resync-appointments.ts`. Test: `resync-appointments.test.ts`.

## posSoft delta (catch-up) import (2026-11-24)

- After the one-time migration, posSoft kept receiving data; the one-shot imports use random ids and a not-empty guard, so they cannot "add only the new rows". `npm run import:possoft-delta -- --old <old.sql> --file <new.sql> --password <value> [--dry-run]` compares the fresh export against the already-imported one and brings across only the new sales, appointments and prescriptions.
- `diff-dump.ts` filters the fact tables to the primary keys that are new; `import-sales.ts` and `import-clinical.ts` gained an `append` mode that skips the empty-table guard, reuses existing patients / products / accounts / banks / doctors instead of duplicating them, and continues invoice numbers from the current maximum. It is idempotent against the DB (sales by the `posSoft sale #<id>` note marker; appointments/prescriptions by patient + doctor + date (+ time)), so a second run adds nothing.
- Covers sales + clinical; the deterministic medical / blood-work / BHRT / history imports are re-run on the fresh export afterwards to catch their new rows. Known limitation: payments/items added to a pre-existing sale/appointment are not synced. Code: `import-delta.ts`, `diff-dump.ts`. Test: `possoft-delta.test.ts`. Docs: `docs/POSSOFT_IMPORT.md`.

## Full medical history in the intake import (2026-11-24)

- The Medical history tab was missing most of its data: the hormones / contraception / periods block did not show, and the lifestyle fields (alcohol / smoking / exercise) came through empty even though posSoft had them. Cause: `history-mapper.ts` only mapped conditions / surgeries / family / allergies / diet / relationship and had omitted the rest of `medical_history`.
- Added the hormones / contraception / periods block, the medication flags (UTI antibiotics, pain, mood, sleep, weight-loss) and alcohol / smoking / exercise, using the posSoft value→label maps from `admin/view/Appointments_remarks.html.php`. `havingPeriods` is only set to `yes` when both the last-period date and cycle are present, so the section passes its Zod `superRefine` instead of being dropped.
- The history import's section insert now upserts on `(consultation_id, section_key)` (`DO UPDATE`), so re-running it after this change refreshes already-imported sections with the new fields instead of skipping them. Re-run `npm run import:possoft-history` after deploy to back-fill live data (do it before clinicians edit imported consultations — it overwrites the imported section data). Real export: medical_history now populated for ~1,826 consultations (alcohol 677, hormone therapy 578, periods 714), sections ~8,420. Code: `history-mapper.ts`, `import-history.ts`. Test: `possoft-history.test.ts`.

## Clinical remarks from the appointment remark (2026-11-23)

- The dashboard shows a past visit's clinical remarks from the `clinical_assessment` section's `plan`; the posSoft narrative is the appointment's `app_remark`, so imported visits showed "No remarks recorded". The history import now sets `clinical_assessment.plan` from `app_remark`, and `npm run fix:clinical-remarks [-- --dry-run]` (`fix-remarks.ts`) back-fills already-imported data, creating a consultation for remark-only appointments. On the real data ~4,900 visits gain their clinical remarks. Test: `fix-remarks.test.ts`.

## Clinical data to the doctor's branch (2026-11-23)

- The clinical import had placed appointments and prescriptions in the patient-city branch; an appointment belongs to the doctor's clinic branch, so a doctor's appointments were split across branches and a branch view showed too few. The import now uses the doctor's branch for appointments and prescriptions.
- `npm run fix:clinical-branches [-- --dry-run]` (`fix-branches.ts`) re-aligns already-imported data: appointments/payments/consultations/sections/prescriptions/items to the doctor's branch, and medical records (+ files), blood work and BHRT to each patient's most-used appointment branch. Idempotent. Run after `fix:doctor-branches`. Test: `fix-branches.test.ts`.

## posSoft intake history → consultations (2026-11-23)

- `npm run import:possoft-history -- --file <dump.sql> [--dry-run]` turns each `customers_history` row into a consultation on the matched appointment (matched by patient + date + time), with its structured sections. The ~300 posSoft columns map into the 9 consultation sections (`history-mapper.ts`); every section is validated through the dashboard's own `SECTION_SCHEMAS` before saving, so only renderable data is stored and invalid sections are dropped. Idempotent (deterministic ids). Real export: ~1,835 consultations, ~7,800 sections, ~93 unmatched appointments, ~35 dropped sections. Code: `import-history.ts`. Test: `possoft-history.test.ts`.
- The whole posSoft migration is now covered: sales, catalog, doctors, appointments, prescriptions, medical records + files, blood work, BHRT, and intake history.

## posSoft blood work + BHRT (2026-11-23)

- `npm run import:possoft-clinical-extra -- --file <dump.sql> [--dry-run]` adds blood-work results (9 tests, value + unit + date; a missing per-test date borrows another test's date in the same row) and BHRT status logs, per patient in the patient-city branch. Idempotent (deterministic ids). Real export: ~4,900 blood-work results, 908 BHRT logs. Code: `import-clinical-extra.ts`. Test: `possoft-clinical-extra.test.ts`.
- `deterministicId` moved to `possoft-values.ts` (shared with the medical import).
- Intake history (`customers_history`, ~350 columns) still to do: needs a consultation per appointment and a large mapping into the structured consultation sections.

## Doctors across branches + branch fix (2026-11-23)

- `GET /branch/doctors` now lets a super admin with no branch selected (`?branchId=` omitted) list every doctor across branches; the doctor DTO carries `branch { id, code, name }`. A selected branch, or a branch staff member, still sees only that branch. `mountBranchCrud` gained `skipList` so the module registers its own all-branches list route. Test: `doctors.test.ts`.
- `npm run fix:doctor-branches -- --map "username:CODE,username:CODE"` moves already-imported doctors (and their logins) to the right branch; the clinical import still creates all doctors in LHR, so this is the follow-up for the real branches.

## posSoft medical records + files (2026-11-23)

- `npm run import:possoft-medical -- --file <dump.sql> --files <folder> [--dry-run]` creates medical records and uploads their image/pdf files to the `medical-records` bucket (R2), linked to the patient in the patient-city branch. Only jpg/jpeg/png/webp/pdf; other types skipped. Idempotent (deterministic ids + ON CONFLICT + fixed R2 key), not wrapped in one transaction, so it is resumable.
- `npm run possoft:collect-files -- --file <dump.sql> --source <pos-img> --dest <med-files>` copies just the ~5,072 needed files (~2.9 GB) out of the full 9.45 GB `pos-img`, so only those reach the server. Needs no database.
- Real export: 2,005 records, 5,072 files, 26 other-type skipped, 0 missing. Code: `import-medical.ts`. Test: `possoft-medical.test.ts` (fake storage). Steps and mapping: `docs/POSSOFT_IMPORT.md`.

## posSoft clinical import (2026-11-23)

- `npm run import:possoft-clinical -- --file <dump.sql> --password <value> [--dry-run]` adds doctors (with staff logins in LHR, must-change-password), appointments, appointment payments and prescriptions (with lab items from the branch catalog). Runs after the sales import and `npm run seed`; refuses when appointments/prescriptions already exist.
- Missing patients (consultation-only) are created; existing patients matched by phone / `possoft-<cust_id>`. Appointments and prescriptions use the patient-city branch. Code: `import-clinical.ts`, `patient-resolver.ts`; shared city helpers moved to `possoft-values.ts`. Test: `possoft-clinical.test.ts`.
- Still to do: medical records + files, blood work, intake history, BHRT. Steps and mapping: `docs/POSSOFT_IMPORT.md`.

## posSoft catalog in the main warehouse (2026-11-23)

- The sales import now puts every posSoft category and product in the main warehouse (the Super Admin catalog); deleted posSoft products are soft-deleted there. Branch products are copies linked by `origin_product_id`. Shared bank and cash accounts belong to the main warehouse.
- `npm run import:possoft-catalog -- --file <dump.sql> [--dry-run]` adds the same catalog to a database filled by the earlier import and links the branch products. Running it again adds nothing.
- Helpers moved to `possoft-values.ts`; catalog code in `import-catalog.ts`. Docs: `docs/POSSOFT_IMPORT.md`.

## Accounts balance order (2026-11-23)

- The all-accounts view of `GET /reports/accounts-balance` lists the newest account first (opened date, then created time). The single-account ledger stays oldest first so its running balance reads top to bottom.

## posSoft sales import (2026-11-23)

- `npm run db:reset -- --confirm <db name>` empties every table except `typeorm_migrations` and creates the main warehouse again (`src/modules/possoft-import/reset-database.ts`).
- `npm run import:possoft-sales -- --file <dump.sql> [--dry-run]` reads a posSoft MySQL export (phpMyAdmin or mysqldump style, `dump-reader.ts`) and adds sales, items and payments, with the patients, categories, products, banks and account sheets they need (`import-sales.ts`). Branch from `sale_city` (LHR, ISB, MUL, KHI). Refuses to run when sales already exist.
- No stock, journal or audit rows; payments are approved so balances include them; images and payment screenshots are not copied.
- Steps for the live server and every mapping rule: `docs/POSSOFT_IMPORT.md`. Test: `possoft-import.test.ts`.

## 2026-11-19 — Plan chat messages say what changed

- The chat message for a plan change starts with the short line (same as the push) and lists the details on the next lines: "Medicines: …" for a new plan, "Medicines added: …" / "Blood tests removed: …" for edits, and a short plain-text preview of the plan text.

## 2026-11-19 — Plan changes in the patient chat

- Migration `1795900000000-ChatPlanLink`: `chat_messages.treatment_plan_id` (FK to `treatment_plans`, set null on delete).
- When a doctor adds or changes a plan in the doctor app, a doctor message with the same text as the push ("Added medicines to your plan." …) is posted in their chat with the patient, linked to the plan. Chat messages carry `planId`; the patient app opens My plan from it. The push still goes once and opens the plan.

## 2026-11-19 — Plans of treatment on the dashboard

- `GET /branch/patients/{id}/treatment-plans` (`consultations.view`) lists the plans of treatment written in the doctor app for this patient in the current branch, with medicines, blood tests (each with `catalogItemId`) and created/updated times. `editable` is true for the doctor who wrote the plan; the dashboard adds and edits plans through the same `/doctor/patients/{patientId}/plans` and `/doctor/plans/{planId}` routes as the doctor app.

## 2026-11-19 — Patient is told about plan changes

- Adding or editing a plan of treatment in the doctor app sends the patient a push from the doctor (`data: { type: "treatment_plan", planId }`). The text says what changed: "Added medicines to your plan.", "Updated your blood tests.", "Updated your plan of treatment." and so on. An edit that changes nothing sends nothing. Expired tokens are removed.
- `GET /patient/treatment-plans` also returns `createdAt` and `updatedAt`.

## 2026-11-19 — Demo visits for testing the apps

- `npm run seed:demo-visits -- --phone <patient phone>` adds two completed visits (60 and 30 days ago) for a demo patient with the doctor of their latest appointment: consultation, clinical remarks and a prescription with catalog medicines, BHRT and blood tests, plus three plans (text, medicines, blood work). It goes through the normal services, so it is audited. Each run adds more; use it only for demo patients.

## 2026-11-19 — Patient app: plans of treatment

- `GET /patient/treatment-plans` returns the patient's own plans (doctor, branch, date, plan text, medicines with dose, blood tests), newest first, read only.

## 2026-11-19 — Medicines and blood tests on plans of treatment

- Migration `1795800000000-TreatmentPlanItems`: `treatment_plans.plan` is optional and `items` (jsonb) holds ticked catalog items with their kind, category, group, name and dose at the time.
- `GET /doctor/plan-options` lists the active medicines (supplement, medicine, GLP, BHRT) and blood tests (lab) of the doctor's branch. Plan create/edit takes `{ plan, catalogItemIds }`; at least the text or one item is required, and every item must be active in the plan's branch.

## 2026-11-19 — Separate plans of treatment

- New table `treatment_plans` (migration `1795700000000-TreatmentPlans`, RLS on): a plan of treatment a doctor adds for a patient without a prescription (branch, patient, doctor, date, HTML plan). The plan text is required.
- Doctor app: `POST /doctor/patients/{patientId}/plans` adds one dated today for the doctor's own patient; `PUT /doctor/plans/{planId}` edits the doctor's own. Both audited. The patient file returns `plans` (newest first, `editable`) and each prescription item now carries `category` so the app can group items like the printed prescription.
- These plans are not printed on a prescription and are not shown on the dashboard yet.

## 2026-11-19 — Doctor app: plan of treatment

- `PUT /doctor/prescriptions/{prescriptionId}/plan` lets a doctor write the plan of treatment of their own prescription (HTML, blank clears it). It goes through `prescriptionsService.update`, so it is audited and shows on the printed prescription and in the patient app. Other doctors get 404, other roles 403.
- The doctor patient file marks each prescription `editable` when it belongs to the doctor.

## 2026-11-18 — Terms of service page

- Public `GET /terms` (and `/terms-of-service`) for Google Play: who may use the app, accounts, not for emergencies, medical information, doctor chat without a promised reply time, fees paid to the clinic, acceptable use, availability, liability, Pakistani law and contact details. The account deletion page links to it.
- The privacy policy now names Cloudflare R2 for files, the clinic server for the app and database, and Supabase only for live chat updates; effective date 18 November 2026.

## 2026-11-18 — Stored files are never deleted

- Replacing a product, category or bundle image or a doctor signature, replacing or removing an appointment or sale payment screenshot, and switching a payment to cash no longer delete the old file from storage; the rows are soft deleted or point at the new file and the old file stays in R2. Only uploads whose save fails are cleaned up. `replaceFile` is removed; callers use `uploadFile`.

## 2026-11-18 — Old files into branch code folders

- `npm run storage:branch-folders` moves files saved before branch code folders (`<branch id>/...`, `voice/...`, `chat/...`) to `<CODE>/...` in R2 and updates the stored paths in every file column, `lab_report_summaries.files` and `chat_messages`. Product images go to `<CODE>/products/...`. Files missing from R2 are reported and left unchanged. It is safe to run again.
- Old copies are kept unless `--delete-old` is passed. Staging and live share the bucket, so run it on both databases first and use `--delete-old` only on the last run.

## 2026-11-18 — All files on R2, branch code folders

- With the `R2_*` vars set, product images move to R2 too, so Supabase holds no files. `publicUrl` returns `PUBLIC_API_URL/api/v1/files/product-images/<path>`, served by the new public `GET /api/v1/files/product-images/*` (cached for a year, cross-origin allowed). Set `PUBLIC_API_URL` (e.g. `https://api.dsmclinics.com`). `storage:copy-to-r2` now copies every bucket.
- New uploads are stored under the branch code instead of the branch id: `payment-proofs/LHR/appointments/...`, `medical-records/LHR/...`, `stock-files/LHR/...`, `doctor-signatures/LHR/...`, `product-images/LHR/products/...`. Chat files use the doctor's branch code (`chat-voice/LHR/<conversation>/...`, `medical-records/LHR/chat/...`); the voice bucket is picked from the file type, and old `voice/...` paths still work. Old files keep their stored paths.

## 2026-11-18 — Private files on Cloudflare R2

- `lib/storage` keeps every private bucket (payment-proofs, medical-records, stock-files, doctor-signatures, chat-voice) in one Cloudflare R2 bucket under `<bucket>/<path>` when `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` and `R2_BUCKET` are set. Signed download links are R2 presigned URLs. `product-images` stays in Supabase because it is public. Without the R2 vars everything stays on Supabase, so nothing changes until the keys are added.
- Stored paths in the database do not change. `npm run storage:copy-to-r2` copies existing Supabase files of the private buckets into R2 and skips files already there, so it can run again after the switch.
- Tests never touch R2 (`NODE_ENV=test`); `src/lib/storage.test.ts` covers R2 and the Supabase fallback with a fake client.
- Switch-over: add the 4 vars to the server `.env`, run `npm run storage:copy-to-r2`, restart the API, then run the copy once more for files uploaded in between.

## 2026-11-16 — Branch to branch stock requests

- `stock_requests.from_branch_id` (migration `1795600000000-BranchToBranchRequests`): a branch can ask another active branch instead of the Super Admin stock. `POST /branch/stock-requests` takes `fromBranchId`; `GET /branch/stock-requests/sources` lists the branches; the catalog takes `?fromBranchId=`.
- The Super Admin approves as before. The branch admin of the source branch sends it with a Stock Out (`toBranchId` + `stockRequestId`); the Warehouse Keeper cannot send a branch request and the source branch cannot send a Super Admin request.
- The receiving branch admin checks and receives it under Incoming stock, with missing/damaged pieces going under observation. Incoming transfers carry `fromBranch`.
- Received products link to the original Super Admin product (`origin_product_id`), so the same product never doubles in a branch.
- Badges: the source branch sees approved requests to send; the Warehouse Keeper counts only Super Admin requests.

## 2026-11-16 — C-Section: one year per C-Section

- Each surgery entry may carry `years` (up to 10); the dashboard fills it for C-Section, one year per C-Section, and keeps `year` as the first of them. CLINICAL_FIELDS.md updated. Tests updated.

## 2026-11-16 — GDN report marks returned orders

- Each GDN order carries `returned` (the sale has a return). Test updated.

## 2026-11-15 — Inventory report: write-offs in branches

- Report rows carry `branchWrittenOff` (approved write-offs at the toBranchId branch, or every branch for the Super Admin stock) and each branch share has `writtenOff`. Test updated.

## 2026-11-15 — Sales list: who entered each sale

- Each sale in `GET /branch/sales` carries `enteredBy` (staff name) next to `createdAt`. Test updated.

## 2026-11-15 — A new sale always takes its payment date

- `POST /branch/sales`: the earliest payment date wins over a typed `date` (the typed date is used only when no payment has a date). Test updated; full suite 44/356 green.

## 2026-11-15 — Store receipts: missing or damaged pieces go under observation

- `POST /branch/stock-receipts/:grnNo/confirm` takes `issues` (label + missing/damaged + note) for labelled lines instead of `missingSerials`: those pieces go under observation at the Super Admin stock (linked by the GRN number) for the Super Admin or the Warehouse Keeper to decide, instead of being written off at once. Unlabelled lines still use `receivedQty`. Receipt lines list their `serials` and `issues`. Test added; full suite 44/356 green.

## 2026-11-15 — Received transfers show what was held; write-off product filter

- Incoming stock items carry `issues` (label, reason, status, hold number) for the pieces held while receiving.
- `GET /branch/inventory/write-offs` takes `productId` (matches the product in every branch). Test updated.

## 2026-11-15 — Expired write-offs only for expired batches

- A write-off with reason `expired` is refused (400) unless the batch is past its expiry date; use damaged or lost otherwise. Test updated; full suite 44/355 green.

## 2026-11-15 — Return outcomes and Warehouse Keeper write-offs

- `expired` is no longer a return inspection outcome (old records keep it). The Warehouse Keeper can report write-offs (they wait for the Super Admin like a branch). Tests updated; full suite 44/355 green.

## 2026-11-15 — Counting transfers on receipt, under observation for the Super Admin

- `POST /branch/incoming-stock/:transferNo/receive` takes `issues` (label + `missing`/`damaged` + note): those pieces go under observation at the branch (linked to the transfer and request), the rest into stock. Incoming stock items list their `serials`.
- Stock holds: `POST /branch/stock-holds` takes `serials` (up to 50) and returns the list; reasons for new holds are damaged, label issue, other (no expired). New reason `missing`, status `sent_back`, decision `send_back` (piece moves back to the Super Admin stock with its ledger lines). The Super Admin can decide any hold. List filters: reason, productId, from, to. Migration ReceiveIssues (enum values + `transfer_no`). Tests added; full suite green.

## 2026-11-15 — Damaged returns: send to lab or remove

- New return disposition `lab` (migration ReturnLab: enum values `lab`, item status `at_lab`, event `sent_to_lab`, columns `lab_sent_at`/`lab_sent_by` on sale_return_items). Inspection can send an item to the lab; the branch cannot change it after that.
- `GET /branch/lab-returns?status=waiting|done` and `POST /branch/lab-returns/:itemId/decide` (`restocked` or `damaged`) for the Lab Officer and the Super Admin, across branches. Repaired goes back into the stock the sale came from; the return completes when nothing is open. Sidebar badge and push `labReturns`.
- `damaged` stays "remove from inventory" straight away. Tests added; full suite 44/353 green.

## 2026-11-15 — A sale is dated the day its payment came in

- `POST /branch/sales` without a `date` now takes the earliest payment date (then today), as posSoft: the sale date is the day the money came in, and the entry time stays in createdAt. Test added.

## 2026-11-15 — Inventory report: replaced column

- The inventory report rows and totals now carry `replaced` (pieces sent out as free replacements); before, they only showed in the closing stock. `adjusted` (write-offs and sale edits) is documented. Test updated.

## 2026-11-14 — Sales list: returns on each sale

- Each sale in `GET /branch/sales` now has `returns` (how many returns) and `returnedQty` (pieces brought back), so a return without a refund is visible too. Test updated.

## 2026-11-14 — Sales list: refunds are not taken off the net amount

- `netAmount` and `meta.totals.net` are now the money received on the sale; a return refund is shown in its own Refund column and in Returns, and leaves the account chosen as "Paid from" on the return. Tests updated.

## 2026-11-14 — Sale products report includes partly paid sales

- `GET /branch/reports/sale-products` now lists handed-over sales that are paid or partly paid (was paid only); Received and Remaining show what came in and what is owed. Unpaid and awaiting-approval sales stay out. Test added.

## 2026-11-14 — Sales list: net amount is the money received

- `netAmount` on each sale and `meta.totals.net` are now money received minus refunds (were total minus refunds), so a partly paid sale shows what was actually paid; Remaining still shows what is owed. Tests updated.

## 2026-11-14 — GDN report: received and remaining per order

- Each order of `GET /branch/sales/gdn-report` now also returns `received` and `remaining` (from the sale). Test updated.

## 2026-11-14 — Appointment payment report: booking line counts earlier advances

- The booking line (the day the appointment was entered) now counts payments dated before that day, so an appointment entered late with an earlier advance no longer shows Unpaid with the whole fee remaining. Test in `appointment-refunds.test.ts`.

## 2026-11-12 — Free replacements for damaged or expired returns

- Migration `SaleReplacements1795200000000`: tables `sale_replacements` / `sale_replacement_items` (RLS on), enum `sale_replacement_status` (pending, sent), stock movement type `replacement`.
- Return reasons `damaged` and `expired` can be chosen again ("on arrival").
- `POST /branch/returns/:id/replacements` (branch_admin, dispatcher): same products, up to the returned qty. Office sale: stock and labels leave now. Online sale: pending until `POST /branch/replacements/:id/send` at the stock branch. Numbered `<CODE>-REP-000001`.
- Not a sale: no payment, no revenue, not in sales, GDN or tax figures. Replacement pieces are linked to the original sale (`soldOnSaleId`), so returnable = sold + replaced - returned.
- `GET /branch/replacements` (list, filters status/saleId/saleReturnId/dates), `GET/DELETE /:id` (delete only while pending). A return with a replacement cannot be deleted.
- Tests: `replacements.test.ts`.

## 2026-11-13 — Replacement approvals and replacements without a return

- Migration `ReplacementApprovals1795300000000`: status enum is now pending_approval / approved / rejected / sent (old `pending` became `approved`); `reason`, `decided_by`, `decided_at`, `decision_note`; `sale_return_id` nullable; new table `sale_replacement_files` (RLS on).
- Numbering follows the sale like repeat visits: `<invoiceNo>.1`, `.2` (`replacement_seq` per sale, unique `(sale_id, replacement_seq)`). Existing replacements were renumbered.
- Every replacement (with or without a return) waits for the Super Admin: `POST /admin/replacements/:id/approve|reject` (reject needs a note). Send only when approved; the stock leaves at send (office: selling branch, online: Dispatch Department). Delete only while pending approval.
- `POST /branch/sales/:id/replacements` (branch_admin, dispatcher): without a return, reason required, up to sold - returned - already replaced without a return (rejected ones do not count). Optional proof files (multipart `files`). `GET /branch/sales/:id/replaceable`, `GET /branch/replacements/:id/files/:fileId/url`.
- List filter `kind=with_return|without_return`. Badge `replacements`: Super Admin = waiting for approval, branch = approved and waiting to be sent from its stock; push and realtime on every change.
- Tests: `replacements.test.ts` rewritten (approval, without a return, online).
- Reason `expired` can no longer be chosen for a new return or a replacement (expired stock is never sent); old rows keep it. The inspection outcome Expired stays.

## 2026-11-12 — Doctor app: patient medicines

- `GET /doctor/patients/{patientId}/medicines`: medicines and supplements of one of the doctor’s own patients, grouped by prescription, newest first. Same data as the patient app Medicines screen (`patientIntakeService.medicines`). Other patients get 404.
- Mobile: doctor home has a Medicines tile (choose patient, then list) and the patient file has a Medicines button next to Message.

## 2026-11-12 — App uploads follow the patient visit

- Patient app uploads (`POST /patient/documents`) now go to the branch of the same visit the medical history form uses (`targetVisit`: next open visit, else latest open, else latest completed) and are linked to that appointment.
- Before, they went to the branch of the latest-dated appointment, so a doctor in another branch saw an empty Medical records panel.
- Falls back to `homeBranchOf` when the patient has no visit.

## Patient app: medical history form and medicines (2026-11-11)

- GET /patient/intake and PUT /patient/intake/{basic_info|medical_history|additional_symptoms}: the patient fills the same form as the patient link (basic information, this visit, past diagnoses, symptoms) for the next booked visit (else the latest booked one). It is saved into that visit's consultation, where the doctor sees and edits it. The app shows the whole Medical history section of the dashboard (hormones and periods, conditions, surgeries, family history, medications, allergies and lifestyle), so every field of that section can be sent; unknown keys are dropped and the saved data is merged. Once the doctor completes the consultation the form is read-only for the patient (409). Consultation open/save and patient update accept a missing actor for these app writes.
- GET /patient/medicines: the medicine and supplement items of every prescription, newest first; other items stay on the prescription.
- Test in patient-app.test.ts.

## Public privacy policy and account deletion pages (2026-11-11)

- GET /privacy (also /privacy-policy) and GET /account-deletion (also /delete-account) serve public HTML pages for the mobile app and the Play Store listing, outside /api/v1 and without login. The clinic name, phone, email and address come from company_info and are HTML-escaped. The privacy page states what the app collects, the AI reading of lab reports (Google Gemini or OpenAI), the service providers and the permissions; the deletion page explains the in-app request and what is closed versus kept as medical records. Test in legal.test.ts.

## Lab records read by AI on upload, one phone per doctor (2026-11-11)

- New POST /branch/patients/{id}/medical-records/{recordId}/scan (optional fileIds) and POST /patient/documents/{id}/scan (recordScanService): the PDFs and photos of a lab record (up to 5) are read by AI, the clinical summary is saved, and the blood work values go straight into the table on the report date, or the record date when the report shows none. Imaging is skipped. The clients call it right after an upload, so a slow AI answer never fails the upload. Blood work and summaries accept a missing actor for patient uploads.
- A doctor's phone must not match another doctor's (last 9 digits): checked when staff is created or edited and when a doctor edits the own profile (409). The app login by phone now tries every doctor with that phone instead of the first one only. Production has no shared doctor phones today.
- Tests in patient-app.test.ts and doctor-app.test.ts.

## Family history: Hypertension (2026-11-10)

- medical_history familyHistory conditions accept hypertension.

## Surgical history: None (2026-11-10)

- medical_history surgeries accept no_surgery, which cannot be sent together with a surgery. Test in consultations.test.ts.

## Clinical remarks: Musculoskeletal disorder complaint (2026-11-10)

- clinical_assessment complaints now accept musculoskeletal_disorder, which the dashboard offered but the API refused with a 400. Every other dashboard option was checked against the section schemas and matches. Test in consultations.test.ts.

## Prescription date follows the visit (2026-11-10)

- A prescription written for a consultation without a date takes the date of that appointment, not today. Test in prescriptions.test.ts.

## Earliest batch goes out first (2026-11-10)

- A scanned label is refused on a sale, an online dispatch or a stock out (stock request sending) while the same branch still has in-stock labels of an earlier batch of that product: sooner expiry first, then the batch added first. Batches too close to expiry to go out and pieces under observation do not count. No override. The error names the batch to use and its labels.
- GET /branch/inventory/items/serial/{serial} returns firstBatch for an in-stock piece (the earlier batch and the in-stock labels of every earlier batch) so scanners can warn at once. Test in serials.test.ts.

## Repeat visits: APP#4.1 (2026-11-09)

- Migration AppointmentRepeats1795100000000 (run it before deploying): appointments get repeat_of_id and repeat_no. The number is unique for main appointments and (number, repeat) for repeats; appointment_no now takes its default from the sequence, so a repeat reuses the first appointment's number and the next new booking does not skip one.
- Booking with repeatOfId makes a repeat visit of a completed appointment of the same patient, with any doctor and no time limit. Picking a repeat repeats its first appointment, so APP#4.1 then APP#4.2. Its fee is 0, its type follow up, and it takes no payments; its fee and patient cannot change. An appointment with repeats cannot be deleted before them.
- repeatNo and repeatOfId in the appointment responses, calendar, consultations, patient profile, doctor app, patient app, patient link and payment lists; search finds APP#4.1. The list filters repeat=true/false. New GET /branch/appointments/summary gives main appointments, repeats and new patients for a period. The summary dates are optional (left out: every date). The summary takes the same filters as the list (status, mode, visitType, bhrtStatus, repeat, search). Sorting by number puts repeats right after their number. Repeats stay out of the appointment payments report; the appointment report shows APP#4.1. Tests in appointment-repeats.test.ts.

## Appointment payments report: payment history per appointment (2026-11-09)

- Each entry's appointment now carries history: every payment and refund of that appointment (date, amount, method, account), whatever the period, so the dashboard can break a fully paid due down.

## Under observation: labelled pieces held back while sending (2026-11-07)

- New stock_holds table (migration StockHolds1795000000000, run it before deploying) and /branch/stock-holds. The Warehouse Keeper (while sending a stock request) and the Dispatch Department branch admin, store keeper or dispatcher (while dispatching an online order) scan a label with a reason (damaged, expired, label issue, other) and a note. The label becomes quarantined, so it cannot be sold, sent or dispatched; stock on hand does not change. Each hold gets a number like HFLC-UO-000001.
- Only the Warehouse Keeper (any hold) and the Dispatch Department branch admin (its own holds) decide, with a required note: release (label back in stock), write off (an approved write-off record, stock out, label damaged/expired/written off) or send to the supplier (stock out, label supplier returned). The Super Admin only sees them.
- The Super Admin and the Warehouse Keeper see every hold, the Dispatch Department sees its own, other branches see the holds on their own stock requests. Stock requests now return holds. Sidebar badge observations; push and realtime pings include it. Unlabelled counts no longer treat held labels as free stock. The label status text reads "is under observation". Tests in stock-holds.test.ts.

## Appointment payments report: visits of the period (2026-11-07)

- /admin/reports/appointment-payments also returns visits: appointments whose visit date is in the period but that have no entry in it (booked earlier, nothing paid in the period). Each is a row of kind visit, amount 0, with the payment state at the end of the period; sr numbers continue after rows. rows and the summary are unchanged. Test in appointment-refunds.test.ts.

## P&L: list price with the discount apart, product sales breakdown (2026-11-07)

- /admin/reports/profit-loss products: avgSalePrice is now the price the item was sold at before any discount (qty x unit price / qty); new gross and discount (line discounts plus the item's share of the overall sale discount). Revenue and profit stay net of the discount.
- New GET /admin/reports/profit-loss/product-sales?year&month&branchId&product (Super Admin): every sale and return of one product in the period with invoice, patient, branch, qty, price, discount, revenue received, not received, cost and profit, plus per-branch totals. Its totals equal the product row of the report. Test in profit-loss.test.ts.

## Recipe and batch items keep their order (2026-11-07)

- recipe_items and material_batch_items get a position column (migration ItemPositions1794900000000; existing rows numbered by created_at, then id). Items are saved in the order they were sent and listed by position. Before, all items of one save shared created_at, so their order was random (the flaky manufacturing test).
- Full suite: 332 passed.

## Auth hardening after the security audit (2026-11-07)

- Staff access tokens now die with their session: authenticate checks staff_sessions (same user, not revoked, not expired) next to the profile, so logout, logout-all, password change, reset, deactivate and reuse detection take effect at once instead of up to 15 minutes later.
- New POST /auth/logout-all ends every session of the signed-in staff member.
- Patient refresh tokens: rotation runs in a transaction with FOR UPDATE; replaying the previous token after 30 s revokes the session (reuse). Migration PatientSessionRotation1794800000000 adds previous_hash, rotated_at, revoked_reason to patient_sessions. Run it before deploying.
- Patient password change ends the patient's other sessions (and their push tokens); the current phone stays signed in.
- One password module (src/lib/password.ts) for staff and patients: it also reads the old patient form scrypt$salt$key and upgrades it on login. An unknown patient phone spends the same hashing time.
- One bearer parser (exported from middleware/auth.ts).
- env: PATIENT_LINK_SECRET must differ from JWT_SECRET.
- Tests: access token after logout / logout-all / password change, session of another user, patient reuse, patient password change, old patient hash. Full suite: 331 of 332; the one failure is manufacturing "stores recipes as rows" (recipe items share one created_at, so their order is random; not auth related).

## PATIENT_LINK_SECRET is its own secret (2026-11-07)

- Patient history links, patient app access tokens and chat channel names are signed only with PATIENT_LINK_SECRET (required in production). The fallback to SUPABASE_SERVICE_ROLE_KEY is gone, so dropping Supabase later breaks none of them. Links signed before this change stop working (the data was still dummy).
- The service role key is now used only by Storage and the Realtime broadcast.
- AUTH_COOKIE_SAMESITE accepts any letter case (None, Lax).

## Own staff authentication instead of Supabase Auth (2026-11-07)

- Staff passwords move to `staff_credentials` (scrypt N=2^15 r=8 p=3). Migration StaffCredentials1794700000000 copies the bcrypt hashes from `auth.users` (checked on prod: 11 of 11 staff have one), so nobody resets a password; the first login upgrades the hash to scrypt. It also drops `FK_staff_profiles_auth_user`, so new staff no longer need a Supabase user.
- Access tokens are our own HS256 JWTs (15 min; iss, aud, typ, sub, sid, exp checked, no expiry grace) signed with `JWT_SECRET` (required in production).
- Refresh sessions in `staff_sessions`: rotate on every refresh; the previous token replayed within 30 s (two tabs) is refused without harm, later it revokes the session (reuse). 30-day idle and 90-day absolute limit.
- New `POST /auth/logout` (body or cookie). Password change ends the other sessions; reset, deactivate and delete end all of them. 10 wrong passwords lock the account for 15 minutes (429); an unknown login spends the same hashing time.
- The dashboard sends `X-Auth-Transport: cookie`: the refresh token comes back as an HttpOnly cookie on /api/v1/auth (`AUTH_COOKIE_SAMESITE`, `AUTH_COOKIE_DOMAIN`) and the body has refreshToken null. The mobile app keeps sending it in the body.
- Supabase stays for Storage and Realtime only. Tests: auth.test.ts rewritten (rotation, reuse, logout, cookie, lockout, legacy hash), jwt.test.ts. Full suite: 326 passed.

## Cash goes to cash accounts, all-dates reports (2026-11-06)

- Sale and appointment payments: cash must go to a cash account sheet and online to a bank sheet (400 otherwise), on add and on edit. Test in sales.test.ts.
- /branch/inventory/report without from covers every date (was this month).
- /admin/reports/appointment-payments?all=true returns every entry of every date (also payments dated after today, like the Month view). Test in appointment-refunds.test.ts. Full suite: 318 passed.

## Sale date moves its stock, no future appointment payments (2026-11-06)

- Saving an office sale with a date now moves its stock movements to that date (stockLedger.redate: reverses each live movement on its old date and posts it again on the new one; the ledger stays append-only). Before, a changed sale date left the stock on the old day, so the inventory report counted it in the wrong month. Test in sales.test.ts.
- Appointment payment date (add and edit) cannot be after today. appointment-refunds.test.ts now uses past dates and checks the 400. Full suite: 317 passed.

## Batch cost edits, office payments, GDN period (2026-11-06)

- Editing a stock in's unit cost now overwrites its batch cost and copies it to the branch copies of that batch and to their transfer receipts (syncBatchCost next to syncBatchDates), so Profit & Loss uses the corrected cost. Test in transfers.test.ts.
- Office sale payments are approved when they are saved (create, add, money edit); only online order payments wait for approval. Tests updated.
- GDN report takes from and to (up to a year): opening = waiting before from, dispatched/cancelled = within the period, closing = still waiting at to; office sales of the period. date still works for one day. Test in gdn-report.test.ts. Full suite: 316 passed.

## Stock in takes no files (2026-11-06)

- /branch/stock-ins create is JSON only (no multipart "files") and its /attachments routes are gone (404); stock outs keep attachments. OpenAPI updated. inventory.test.ts checks it. Full suite: 315 passed.

## posSoft data import to production (2026-11-05)

- Imported from the posSoft MySQL dump with one-off scripts (not in the repo): 8 doctors (LHR: Shawana Mufti, Nazeel Faryal, Mishal Zaman; MUL: muskan; KRH: Shazia; ISB: Zahra, Ayesha Mohsin, Sawaira) with temporary passwords and forced change; banks (Meezan Bank, easypaisa, jazzcash, Al barka) and 6 account sheets per branch from the old accounts_sheet; 4733 patients; 5834 live appointments keeping APP numbers; 6770 payments (Rs 39,355,452). appointments_appointment_no_seq set to 7700.
- Rules: deleted appointments skipped; branch = doctor's branch; fee = sum of payments; patients merged by phone last 9 digits (108 merged), 11 patients with unusable phones got placeholder numbers (+99 + old id); 140 wrong time ranges fixed (12-hour slip, else 45 minutes); blank mode → physical (22); blank New/Followup → new for the patient's first visit, followup after (4077); remarks and issues converted from HTML to text; "Select Cash"/"Select Account" payments → Cash sheet; payment proof and remark screenshots not migrated. Doctorless APP#48 → Nazeel Faryal, APP#74 and APP#3860 → Shawana Mufti (as posSoft lists them).

## Profit & loss by product (2026-11-02)

- /admin/reports/profit-loss takes ?product=<name>: summary, months, branches and the products table count only that product (its share of the received money by line total, its own cost, its share of refunds by item value, its returned cost). The response adds product and productNames (every product sold in the year, for the filter). Test in profit-loss.test.ts. Full suite: 315 passed.

## Appointment payments report is a ledger (2026-10-27)

- Replaces the day/month endpoints with GET /admin/reports/appointment-payments?from&to&branchId (Super Admin, up to 366 days): one entry per booking without a same-day payment, advance (before the visit day), balance (on or after it) and refund, oldest first. Each entry carries the appointment (no, visit, fee), the total paid and refunded after it, remaining after it, the state after it and fullyPaidHere. Entries never drop out when an appointment is fully paid. Summary: bookings, advance, balance, refunds, net, fully paid.

## Appointment refunds and appointment payments report (2026-10-27)

- Migration `1794600000000-AppointmentRefunds`: table appointment_refunds (amount, method, account, date, note; RLS on) and account_movements gains appointment refunds as credit.
- POST/DELETE /branch/appointments/:id/refunds (Super Admin only, Idempotency-Key on POST): only a cancelled appointment, at most received − refunded. Detail returns refunds and refundedAmount. An appointment with refunds cannot go back to booked; a payment edit or delete that would leave less than the refunds is refused; deleting an appointment removes its refunds.
- GET /admin/reports/appointment-payments/day?date&branchId and /month?month&branchId (Super Admin). A payment dated before the visit day is an advance, on or after it a balance; fully paid = payments reach the fee; still due = visit day passed and fee not covered (cancelled excluded); cancelled with money kept = held. Day: opening due, advance, balance, fully paid, refunds, closing due, one row per appointment (sr, booked day, fee, advance, paid today, refund, total, remaining/held, state). Month: one line per day plus totals.
- Tests: appointment-refunds.test.ts. Full suite: 314 passed.

## GDN report: office sales on the Dispatch Department view (2026-10-26)

- type=office|all on the Dispatch Department (Super Admin) now lists the office sales of every branch of that day; on a branch it stays that branch only. Non Super Admin callers always get type=online. Test in gdn-report.test.ts.

## Sale products report: Sr. and posSoft export (2026-10-26)

- sale-products rows carry sr (newest = highest) and the Sr. column comes first.
- ?layout=products (used by the dashboard export) gives the posSoft sheet: Sr., Sale ID, Date, Customer, Phone, then a name / Qty / Price column for every product sold in the period (- when not in the sale; Price is the line total), then Total Qty, Total Amount, Discount, Received, Remaining, Payment, with totals per product. Tests in reports.test.ts.

## Profit & loss report, unit cost required (2026-10-26)

- GET /admin/reports/profit-loss?year=&month=&branchId= (Super Admin only, `profit-loss.service.ts`). A sale counts on its sale date (office) or dispatch date (online); revenue is the approved payments (capped at the sale total) less refunds of returns dated in the period. Cost is ABS(qty) x batch unit cost of the sale movements, less the cost of restocked returns; a batch without cost uses the last known cost of the product (same root product), flagged as estimated. Overall discount and unpaid part are shared over the lines by line total. Returns: summary, 12 months, products (list price, last cost, avg sale/cost, margin), branches.
- Stock In now requires unitCost (create, update, GRN edit add/update cannot clear it). Tests send a cost.
- Note: purchase entries on products (posSoft initial purchase) still copy their unit price into the product sale price.
- Tests: profit-loss.test.ts. Full suite: 310 passed.

## Top products by day, month or year (2026-10-26)

- GET /branch/dashboard/top-products?range=today|month|year: the six most sold products by units (all branches for the Super Admin without ?branchId=). Needs dashboard.view and sales.view. Test in reports.test.ts. Full suite: 307 passed.

## Audit fixes: packages, clinic day, safe logs, idempotency (2026-10-24)

- Packages: `npm audit fix` (zod 4.6.7, multer 2.5.0, body-parser 2.4.0) and an `overrides` entry so `@vercel/cli-config` uses the same zod. `npm audit --omit=dev`: 0.
- `today()` is the Pakistan date (`Asia/Karachi`, `Intl`), not UTC; `TODAY_SQL` replaces `CURRENT_DATE` in expiry queries. Test: `lib/clinic-day.test.ts`.
- Logs: `safePath` drops the query string and hides the token of `/public/patient-history/:token` in pino-http and the unhandled-error log. Test: `lib/logger.test.ts`.
- Idempotency: `middleware/idempotency.ts` with `Idempotency-Key` on sale create, sale payment, appointment create, appointment payment and return create. A 2xx answer is stored 24 h and replayed (`Idempotent-Replayed: true`); a failed answer frees the key; a second request while the first runs gets 409. Migration `1794500000000-IdempotencyKeys` (table `idempotency_keys`, RLS on). Test in `sales.test.ts`.
- Full suite: 306 passed.

## Rate limits per user and per account (2026-10-24)

- `rateKey`: a limiter counts by its own key (lower-cased), else the signed-in staff user, else the patient, else the IP (`ipKeyGenerator`).
- Logins (`/auth/login`, `/app/login`, patient login, password login, reset): `loginGuard` = 10 wrong attempts per account per 15 min (Redis) + 200 attempts per IP per 15 min. Refresh: 60 per IP per 15 min. Change password: 10 wrong per user per 15 min.
- After sign-in, `authenticate` / `authenticatePatient` apply `perUserLimit`: 300 requests per user per minute, in memory (not Redis, to save commands). The `/api` network guard is 1,500 per IP per minute, in memory.
- Chat messages (60/15 min) and patient requests (30/15 min) now count per patient instead of per IP.
- Full suite: 302 passed.

## Return value, doctor month calendar (2026-10-24)

- `GET /branch/returns/sale/:saleId/returnable` gives the sale `discountPercent` and per item `unitPrice` (line total ÷ qty × sale total ÷ subtotal), so the overall discount is shared by price.
- Doctor app: `/doctor/home` schedule is today only; `/doctor/appointments?month=YYYY-MM` returns the whole month (up to 500).

## Overall discount needs the Super Admin (2026-10-24)

- A discount request without productId/bundleId is an overall request: `saleAmount` + `discountPercent` (stored as qty 1 × unit_price = sale amount). DTO has `scope: 'item' | 'sale'`. Migration `1794400000000-OverallDiscountRequests` lets product_id and bundle_id both be null.
- Sale create (and `autoDiscount`) by anyone but the Super Admin needs `discountRequestId` of an approved overall request when the sale discount is above 0; the discount amount may not exceed the approved amount. The request becomes `used` by the sale.
- Sale edit checks it only when the discount percent or amount grows; a lower or equal discount, or the Super Admin, needs nothing.
- Tests: new overall test in `sales.test.ts`; older tests get approvals. Full suite: 299 passed.

## Office sales get a GDN (2026-10-23)

- An office sale gets its GDN number when it is saved: `<branch code>-GDN-000001`, from the branch's own `gdn` sequence; `dispatched_by` is the cashier. The GDN print uses the sale date as its dispatch date.
- `GET /branch/sales/gdn-report` takes `type=online|office|all` (default `online`, so the Dispatch Department report is unchanged). Office sales of the branch count as booked and dispatched the same day; orders carry `saleType` and the summary `office` / `officeAmount`. A dispatch branch never shows office sales.
- Older office sales have no GDN number; nothing is backfilled. No migration. Full suite: 298 passed.

## Lab Officer delete of a stock-in entry (2026-10-23)

- A GRN edit may now remove every line; approving such a request deletes the whole entry and reverses its stock.
- `add: []` and `update: []` are accepted, so the dashboard sends a delete as `{ update: [], add: [], remove: [id] }`.
- A pending GRN is deleted at once; a confirmed one waits for the Super Admin. Test added in `stock-in-edits.test.ts`. Full suite: 297 passed.

## Scale hardening (2026-10-23)

- Shared rate limits: login, patient login, patient requests, app login and chat messages count in Upstash Redis when `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` (or Vercel's `KV_REST_API_URL` / `KV_REST_API_TOKEN`) are set; one EVAL per hit. If Redis fails they fall back to memory. The general `/api` limiter stays in memory. `src/lib/rate-limit.ts`.
- Staff tokens are verified locally against the Supabase JWKS (ES256, cached 10 min, forced refresh at most once a minute); unknown keys, an issuer or audience that does not match `SUPABASE_URL` (trailing slash ignored) and non-JWT tokens fall back to `auth.getUser`; only a bad signature or an expired token is refused outright. The staff status check on every request is unchanged. `src/lib/jwt.ts`.
- Migration `1794300000000-SearchTrigramIndexes`: `pg_trgm` plus GIN trigram indexes on patients name/phone/city, products name, product batch numbers and label serials. Run `npm run migration:run`.
- Reports and the dashboard refuse periods over 366 days or without a start date (400). Server and Vercel set a Postgres `statement_timeout` (`DATABASE_STATEMENT_TIMEOUT_MS`, default 25000, 0 turns it off) so a slow query fails before Vercel's 30 s; migrations run without it.
- Suite: 296 passed.

## GRN edits with Super Admin approval (2026-10-23)

- Migration `1794200000000-StockInEditRequests` (table `stock_in_edit_requests`, one pending edit per GRN). Run `npm run migration:run`.
- `PUT /branch/stock-receipts/:grnNo/lines` {update[], add[], remove[], note}: Lab Officer or Super Admin. While the GRN waits for the Warehouse Keeper, or when the Super Admin edits, it applies at once in one transaction. A Lab Officer edit of a confirmed GRN is first tried and rolled back (so it fails early if it cannot apply), then saved as a request.
- Changing qty or batch replaces the line (old movement and untouched labels removed, new line posted under the same GRN, labels printed again); expiry, mfg date and cost alone update in place. Added lines join the same GRN with its status.
- `GET /branch/stock-receipts/edit-requests`, `POST /admin/stock-receipts/edit-requests/:id/approve|reject` (Super Admin). Receipts carry `pendingEdit`, `manufacturingDate`, `unitCost`. The Super Admin store badge counts waiting edits.
- `stockInService.create/update/remove` accept an outer transaction and, for create, the GRN number and receipt status.
- Suite: 288 passed.

## GDN report access (2026-10-22)

- `GET /branch/sales/gdn-report` answers only a Dispatch Department or the Super Admin (who can pick any branch with `branchId`); other branches get 403.

## Doctor patient file: prescriptions carry their visit (2026-10-22)

- `GET /doctor/patients/:id` prescriptions now include `consultationId`, so the app shows and edits the clinical remarks of the same visit under each prescription.

## Patient create without date of birth (2026-10-22)

- `CreatePatient` and the inline patient on appointments and sales no longer take `dateOfBirth` (it is dropped if sent). `UpdatePatient` still takes it, so the date the patient sets in the app is kept.

## Stock request approval capped (2026-10-22)

- Approving a stock request line above what the branch asked now fails (422, names the products and the asked quantity). Approve less or the same.
- Requests already approved above the ask (e.g. 1 asked, 1111 approved) read and send as the asked quantity: `approvedQty` and the Stock Out limit use `LEAST(approved_qty, qty)`. No data was changed in production.

## GDN day-end report (2026-10-22)

- Migration `1794100000000-SaleCancelledOn`: `sales.cancelled_on` (date), filled from `updated_at` for orders already cancelled. Cancelling an online order now stores the day. Run `npm run migration:run`.
- `GET /branch/sales/gdn-report?date=` (deliveryReport.view): online orders of the day for the Dispatch Department (orders it sends) or a booking branch (orders it booked). Opening = booked before the day and neither dispatched nor cancelled before it; then new orders, dispatched that day (split into earlier and same-day orders), cancelled that day, and closing (carried to the next day). Each order has GDN no., customer, city, booking branch, items, amount and days waited.
- Suite: 283 passed.

## Doctor appointments list (2026-10-21)

- `GET /doctor/appointments?when=upcoming|past&page=` lists the doctor's own appointments in every branch, 30 a page (`hasMore`). Upcoming runs from today, soonest first; past is newest first. `/doctor/home` counts carry `appointments`. Suite: 280 passed.

## Medical history topics trimmed (2026-10-21)

- `medical_history` no longer takes or returns `discussTopics` or `beforeVisitNote` (the dashboard tab and the patient link alike); unknown keys are dropped. The follow up form keeps them. Only `majorComplaint` and `currentMedications` are shared into medical history.
- Read-only production check of voice notes: the one doctor note without `duration_ms` was recorded in the browser as a fragmented MP4, so phones read its length as the first 250 ms fragment. Newer notes carry `duration_ms`.
- Suite: 279 passed.

## Imaging scan year (2026-10-20)

- Each imaging scan takes `year` (1900–2100). `date` stays for older data and is cleared when the dashboard saves a scan again. Suite: 279 passed.

## Patient link form and history report as posSoft (2026-10-20)

- Public link saves now merge with what is already saved, so a partial save never wipes clinic data (family history, severities). For additional symptoms the link only changes its 13 posSoft symptoms (`PUBLIC_SYMPTOMS`); other ticked symptoms and their severity stay.
- `medical_history` takes `beforeVisitNote`. New symptom `lack_of_tolerance` (Lack of tolerance / Rage).
- `GET /branch/consultations/report` rows carry `report.symptoms` {key: severity 0–3 or null}, like the posSoft Patients history table.
- Suite: 278 passed.

## App records, doctor profile and blood work (2026-10-20)

- `DELETE /patient/documents/files/:fileId` removes one file of a report the patient uploaded. If it was the last file, the report goes too. Clinic reports give 403.
- `GET /doctor/patients/:id` now returns `bloodWork` ({dates, tests[{test, unit, points[{date, value}]}]}) from every branch, for the chart and table in the doctor app.
- `GET/PUT /doctor/profile`: the doctor edits their display name, details and phone (the doctor row and the login phone), and first and last name. Password uses `/auth/change-password`.
- Read-only production check: the one doctor voice message has no `duration_ms`. The app now takes the length from the player when the stored length is missing.
- Doctor patient file records now carry `branch` (name) and `createdAt`. The app groups files uploaded together and shows the branch.
- Doctor patient file prescriptions and clinical remarks now carry `branch` (name) next to `doctor`.
- Suite: 277 passed.

## One app login (2026-10-19)

- `POST /app/login` {identifier, password}: a phone number tries the patient password first, then an active doctor with that phone; an email or username logs in a doctor. Other staff get 403. The answer carries role so the app opens the right side. Suite: 274 passed.

## Doctor app API (2026-10-19)

- `/doctor/*` (staff login, doctor role only): home (counts, schedule, latest chats), patients across every branch (unread first, search), patient file (appointments, prescriptions with medicines, clinical remarks, medical records), start a chat, record file links, write remarks of own consultations (PUT /doctor/consultations/:id/remarks keeps other clinical fields), push token save/remove.
- Migration `1794000000000-StaffPushTokens`: `staff_push_tokens`. A patient message pushes to the doctor phone (type doctor_chat) and drops dead tokens.
- Suite: 273 passed.

## Patient history report (2026-10-19)

- `GET /branch/consultations/report` (same filters as the list) adds per visit: age, city, country, BMI, menopause stage/type, age at menopause, the 11 MRS items and scores, FSH / estradiol / total testosterone saved for that consultation, BHRT treatments of its prescription (Serenogest, Estradiol BHRT, vaginal creams, Testofeme) and still on treatment (hormone therapy = currently using). Suite: 269 passed.

## Earlier visits per section (2026-10-19)

- `GET /branch/consultations/:id/previous` returns saved sections of earlier visits (up to this visit date), newest first, 20 per section; medical history carries the shared topics.

## Family history per relative (2026-10-19)

- Medical history takes `familyHistory` [{ relative, who, conditions, other }]; saving fills familyRelatives, familyConditions and familyOther from it so older readers keep working.

## Medical history: None per condition group, surgery year (2026-10-19)

- `MEDICAL_CONDITIONS` adds no_cancer, no_hormonal, no_metabolic, no_musculoskeletal, no_cardiac, no_mental, no_neurological, no_autoimmune, no_liver_gi, no_genitourinary.
- Surgeries take `year` (date still accepted for older entries). Removed form questions stay optional in the schema so older visits keep saving.

## App reports, chat replies and voice length (2026-10-19)

- `POST /patient/documents` takes `type` (medical_record for lab reports, imaging for scans). `DELETE /patient/documents/:id` deletes a report the patient uploaded; clinic records give 403.
- Migration `1793900000000-ChatReplies`: `chat_messages.reply_to_id` and `duration_ms`. Both chat send routes take `replyToId` (same chat only) and `durationMs` for voice notes; messages carry `replyTo` and `file.durationMs`.
- Suite: 268 passed.

## Online sales per branch, 45-day shelf life, GDN and smaller fixes (2026-10-19)

- Migration `1793700000000-BranchOnlineSales`: `branches.online_sales` (on for LHR-001 and ISB-002). A branch without it gets 403 on an online sale; branch DTO, options and `me.branch` carry `onlineSales`.
- New returns take only wrong_item, customer_refused, not_delivered or other as the reason; damaged and expired stay for old rows and for inspection outcomes.
- Completing a consultation completes its booked appointment; reopening it puts the appointment back to booked.
- 45-day shelf life (`inventory/shelf-life.ts`): Stock In refuses a batch expiring within 45 days of the later of today and the entry date; sales, transfers, dispatch and labelled pieces skip such batches with a clear message; availability queries use the same cutoff.
- Migration `1793800000000-SaleGdnNumbers`: `sales.gdn_no`. Dispatching an online order gives `<dispatch code>-GDN-000001`; sale detail has `gdn` (dispatcher, from, booked at, customer) and the delivery list has `gdnNo`.
- Additional symptoms: 104 keys in the nine groups of the symptom sheet; every earlier key kept.
- Tests: `ageBatch` fixture to age a batch. Suite: 266 passed.

## Patient app push for doctor replies (2026-10-18)

- Expo push now goes out with priority high on the Android `messages` channel, titled with the doctor's name, and carries `doctorId` so a tap opens that chat. Tokens Expo reports as DeviceNotRegistered are deleted.
- Push needs a real app build (EAS); Expo Go on Android cannot receive remote push.

## Patient app passwords and editing stock requests (2026-10-18)

- Patients can make an app password after a code login: `POST /patient/me/password` (changing needs the current one), `POST /patient/auth/password-login`, and Forgot password with a fresh clinic code: `POST /patient/auth/reset-password` (signs out other phones). Passwords are scrypt-hashed in the existing `patient_accounts.password_hash`; ten wrong tries lock password login for 15 minutes (`failed_attempts`, `locked_until`).
- Migration `1793600000000-PatientPasswords` adds `password_set_at`. `GET /patient/me` has `hasPassword`; staff app-access shows `hasPassword` and `passwordSetAt` only. The password itself is never shown to anyone.
- `PATCH /branch/stock-requests/:id`: the branch that asked corrects its own request (products, quantities, note) while it is still pending. Same checks as a new request; the item list is replaced.
- Suite: 265 passed.

## Doctor employees, doctor voice notes, patient weight and height (2026-10-18)

- A staff member created (or changed) to the doctor role from Employees now gets a doctor profile, so they show in Doctors and in booking. Migration `1793400000000-DoctorProfilesForDoctorStaff` adds the missing profiles for existing doctor employees.
- `POST /branch/chats/:conversationId/messages` also takes voice notes (same audio types as the patient side).
- Migration `1793500000000-PatientWeightHeight` adds `weight_kg` and `height_cm` to patients. `PATCH /patient/me` accepts `weightKg` and `heightCm`; the staff patient record shows them.
- The push test clears the push keys while it runs. Suite: 264 passed.

## Web Push for staff (2026-10-18)

- Migration `1793300000000-StaffPushSubscriptions` adds `staff_push_subscriptions` (one row per browser, `last_counts` holds the badge counts last pushed).
- `GET /branch/push/public-key`, `POST /branch/push/subscriptions`, `POST /branch/push/unsubscribe`.
- After every watched change, `staffNotify` runs `staffPush.notifyChanges()`: each subscribed person gets one push per badge that went up (only badges they can see). Expired browsers (404/410) are removed.
- Env: `WEB_PUSH_PUBLIC_KEY`, `WEB_PUSH_PRIVATE_KEY`, `WEB_PUSH_SUBJECT`. Generate once with `npm run webpush:keys`. Without keys push stays off.
- Badge counting moved to `src/modules/badges/badges.service.ts`. Suite: 262 passed.

## Staff notifications over Supabase Realtime (2026-10-18)

- `middleware/staffNotify.ts` (mounted on the API router): after a successful POST/PUT/PATCH/DELETE on stock requests, approvals, incoming stock, stock in/out, store receipts, write-offs, discount requests, returns, sale dispatch/cancel, patient requests or patient/doctor chat, the backend broadcasts an empty `badges` ping to the staff channel (`realtime.publish('staff','all','badges',{})`, sent with `waitUntil` from `@vercel/functions` so Vercel finishes it after the response).
- `GET /branch/realtime/staff` (any signed-in staff) returns `{url, key, topic}` (HMAC topic) or null.

## Educational resources from the existing guides (2026-10-16)

- The Super Admin upload (admin routes, bucket) is removed. The five guides that the patient link already uses are copied to `backend/public/resources` and served at `/resources/<file>` (Vercel static from `public`; express.static locally).
- `GET /patient/overview` `resources.items[]` carry `file {name, type, path}` for each guide the doctor marked Yes.
- Migration `1793200000000-DropEducationalResourceFiles` drops the unused `educational_resource_files` table that `1793100000000` created.

## Educational resource files (2026-10-16)

- Migration `1793100000000-EducationalResources`: table `educational_resource_files` (resource_key one of glpDietPlan, generalDietPlan, liverDetox, skinCareRoutine, hairCareRoutine; file path/name/type/size; soft delete; RLS on). New private bucket `educational-resources` (PDF and photos, 10 MB), created on the first upload.
- Super Admin: `GET /admin/educational-resources`, `POST /admin/educational-resources/:key/files` (multipart `files`, up to 5), `DELETE /admin/educational-resources/files/:id`, `GET .../files/:id/url`.
- Patient: overview `resources.items[].files`; `GET /patient/resources/files/:id/url` opens a file only for a resource the doctor marked Yes on the patient's latest visit (404 otherwise).

## History includes this visit, educational resources in the app (2026-10-16)

- Consultation history now also lists the consultation's own appointment (`thisVisit: true`) with its remarks.
- `GET /patient/overview` carries `resources`: the items marked Yes in the latest Educational resources section (`{date, doctor, items: [{key, label}]}`), or null.

## Consultation history shows the plan (2026-10-16)

- `GET /branch/consultations/:id/history` visits carry `plan`: the Plan from the Clinical remarks (clinical_assessment) of that visit. It is HTML from the dashboard editor (p, strong, em, u, s, ul, ol, li) or older plain text; the dashboard sanitises it before showing. Plan limit raised to 50,000 characters.

## Chat realtime instead of polling (2026-10-15)

- New `lib/realtime.ts`: after a chat message is saved the backend sends a Supabase Realtime **broadcast ping** (REST `/realtime/v1/api/broadcast`, service role) with no message content: `{doctorId}` to the patient, `{conversationId}` to the doctor. Failures are logged and never break the send; off in tests.
- Channel names are HMAC topics (`chat-patient-<hmac>` / `chat-doctor-<hmac>`, secret PATIENT_LINK_SECRET) so nobody can guess another person's channel. `GET /patient/chats/realtime` and `GET /branch/chats/realtime` (doctor only) return `{url, key (anon), topic}` or null.
- Needs SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY on Vercel, and Supabase Realtime public channels allowed (default). Checked end to end against the project.

## Stock request limit, sale refunds (2026-10-15)

- `POST /branch/stock-requests` refuses (422) a qty above what the Super Admin stock holds (unexpired), naming each product and the qty there.
- `GET /branch/sales` rows carry `refund` (sum of return refunds) and `netAmount` (total minus refund); `meta.totals` carries `refund` and `net`.

## Shared accounts for every branch, patient Entered by (2026-10-15)

- All account sheets (cash and bank) are shared by every branch and show in every branch's payment options. Only the Super Admin creates, edits or deletes them (403 for others). Reports show the viewing branch's money only (branch column: Shared).
- `GET /branch/patients` rows carry `enteredBy {id, name, role, branchName}`.

## Shared patients and bank accounts, sale labels (2026-10-15)

- Patients are shared: `/branch/patients` and `/options` list every patient, not only the ones linked to the branch.
- Bank account sheets (`type = bank`) are shared by every branch; only the Super Admin creates, edits or deletes them (403 for others). Cash sheets stay per branch. Bank names are reused across branches. No migration: existing bank sheets become visible to all branches.
- Accounts Balance and Account Ledger count only the viewing branch's movements on a shared bank sheet; the branch column shows Shared.
- Sale detail maps DSM labels and batches back to the sale's products, so online sales fulfilled by the Dispatch Department show their labels.

## Discount request customer and transfer receipt (2026-10-15)

- Migration `1793000000000-DiscountRequestCustomer` adds `discount_requests.patient_id` (FK patients, SET NULL) and `customer_name`. `POST /branch/discount-requests` takes optional `patientId` or `customerName`; every request returns `customer {id, name, phone}` (from the sale once used, else the request).
- `GET /branch/inventory/items` takes `group=in_stock|in_branches|sold|other` (same groups as the label batch counts).
- `GET /branch/incoming-stock` takes `?transferNo=` for one transfer (used by the branch receiving receipt).

## Chat: patient photos and voice notes only (2026-10-14)

Patients can now send only photos (JPG, PNG, WebP) or voice notes (M4A/AAC/MP3/WebM/OGG, 10 MB) in chat; PDFs from the patient are rejected with 400. Doctors can still send PDFs and photos. Voice notes go to a new private bucket `chat-voice` under `voice/<conversationId>/`; the bucket is created automatically on the first upload (or run the storage setup script). Signed links are now 10 minutes so audio can stream. Voice notes are left out of the shared files list, and the conversation preview reads "Voice message". No migration needed.

## Patient profile edits and chat files (2026-10-14)

- Migration `1792900000000-PatientAppProfile`: `patients.app_updated_at`. `PATCH /patient/me` lets the patient change name, city, country, age and date of birth (not the phone); it stamps `app_updated_at` and writes an audit entry (`update_from_app`).
- `GET /patient/chats/:doctorId/files`: only the files shared in that chat.
- Full suite 258 passing.

## Patient and doctor chat (2026-10-14)

- Migration `1792800000000-PatientChat`: `chat_conversations` (one per patient and doctor, last message, unread for each side), `chat_messages` (text and/or one PDF or photo in the medical-records bucket under chat/), `patient_push_tokens`. RLS on.
- Patient (`/patient/chats`, `/patient/chats/unread`, `/patient/chats/:doctorId/messages` GET/POST, `.../:messageId/file`, `/patient/push-token`): any doctor the patient had an appointment with; others are 404.
- Doctor only (`/branch/chats`, `/branch/chats/:conversationId/messages` GET/POST, `.../file`): other roles get 403, other doctors 404. A doctor reply sends an Expo push (text: "You have a new message from your doctor", no medical content). `patientMessages` added to `/branch/badges` for doctors. Logout and turning off app access delete push tokens.
- Tests: `chat.test.ts` (5). Full suite 257 passing.

## Catalog for the Super Admin, inventory report booked/total, sale amounts (2026-10-14)

- Catalog (categories, products incl. purchase entries and images, bundles, suppliers) is managed by the Super Admin only: branch admin and accountant keep view. Lab Officer keeps adding suppliers. Tests create catalog through the Super Admin with ?branchId=.
- Inventory report: `booked` (online orders booked and not dispatched yet; per branch where booked) and `total` (now in branches + closing) on every row, totals and branch breakdown. Lab Officer gets inventoryReport.view.
- Sales list: `itemDiscount`, `grossAmount` (before any discount) and `discountTotal` (items + sale) per sale; meta.totals adds `itemDiscount`, `gross`, `discountTotal`.
- Full suite 252 passing.

## Patient app: code-only login (2026-10-14)

- `POST /patient/auth/login` now takes phone + 6-digit clinic code (one use, 24 h, 5 wrong tries). `/patient/auth/activate` and `/patient/auth/change-password` are removed; no passwords are hashed or stored for patients (the `password_hash` column stays unused). A new code also re-enables access that was turned off.

## Dispatcher limits and stock out report (2026-10-13)

- Stock out of the Super Admin stock: Warehouse Keeper only (the Super Admin no longer sends; 403 "Only the Warehouse Keeper sends stock out"). Tests send through a keeper.
- Dispatcher, like Store Keeper, can be created only in the Dispatch Department (422 elsewhere). Existing dispatchers in other branches are not changed by this.

- Dispatcher: `stock` is view only (no Stock In, no editing stock documents, no stock requests). Write-off reports stay open to the dispatcher through `canReportWriteOffs`. Receiving incoming stock is the branch admin only (Super Admin still allowed).
- `GET /branch/inventory/stock-out-report`: one line per transfer (transfer and request numbers, from/to, products, quantity, scanned labels per item, sent by, received by and when); filters from, to, toBranchId, status received / on_the_way. Super Admin sees all; a branch sees what it sent or received.
- Tests: dispatcher limits and the report in `dispatch-department.test.ts`. Full suite 252 passing.

## Patient mobile app API (2026-10-13)

- Migration `1792700000000-PatientApp`: `patient_accounts` (scrypt password hash, lockout), `patient_activation_codes` (sha256 of a 6-digit code, 24 h, one use, 5 tries), `patient_sessions` (hashed refresh tokens, 60 days, rotated), `patient_requests` + `patient_request_events` (statuses submitted, in_review, in_progress, resolved, closed; number `CODE-PR-000001`), `medical_records.uploaded_by_patient`. RLS on every new table.
- Module `modules/patient-app`. Patient routes under `/patient/*` use their own signed access token (15 min) checked against a live session; staff tokens are refused there and patient tokens on staff routes. Every patient route takes the patient from the token. Routes: auth (activate, login, refresh, logout, change-password), me, overview, appointments, history, prescriptions, documents (list, upload into medical records, 2-minute file link), requests. Requests go to the branch of the latest appointment.
- Staff routes: `/branch/patients/:id/app-access` (status, `/code`, `/disable`, permission `patients.update` to change), `/branch/patient-requests` (list, one, PATCH status and reply). `patientRequests` added to `/branch/badges`.
- Tests: `patient-app.test.ts` (8). Full suite 251 passing.

## Read saved records with AI (2026-10-13)

- `POST /branch/patients/:id/blood-work/read-report` takes `recordFileIds` (saved medical record files of this patient in this branch) next to uploaded `files`; up to 5 in total, 15 MB read together. Saved files are fetched from storage on the server.
- Files uploaded from the device are not added to medical records. After a good read they are stored under `{branchId}/lab-reports/` in the medical-records bucket and listed on the summary (`files`: name, type, size, `recordFileId` for saved record files, `stored` for uploads). `GET /branch/patients/:id/report-summaries/:summaryId/files/:index/url` opens an uploaded one.
- Migration `1792600000000-LabReportSummaryFiles`: `lab_report_summaries.files jsonb NOT NULL DEFAULT '[]'` (old summaries get an empty list and keep showing `fileName`).

## Report uploads take HEIC (2026-10-13)

- read-report uses `reportFieldsUpload`: PDF, JPG, PNG, WebP and HEIC/HEIF, 10 MB per file, 5 files. HEIC goes to Gemini as is; with OpenAI it is refused with a clear message (OpenAI does not read HEIC).

## MRS and additional symptoms as one visit record (2026-10-12)

- `GET /branch/patients/{id}/mrs-history` now returns one row per visit (consultation): the MRS scores (or null) and the additional symptoms with severity and the other text of the same visit; the date is the MRS date, else the appointment date. Like posSoft, where both live in the same customers_history row of the appointment.

## GRN print, several reports in one summary (2026-10-12)

- `GET /branch/stock-receipts?grnNo=` returns one receipt (for the printed GRN).
- read-report takes up to 5 files ("files", or the old single "file") in one AI call. Each value carries the date of its document; the saved summary is one for all files and lists every document with its date and what it holds.

## Lab Officer and store receipts (2026-10-12)

- Migration 1792400000000-StoreReceipts: staff role lab_officer (Super Admin stock only, with the Warehouse Keeper); Stock In rows get grn_no, receipt_status, received_qty, receipt_note, confirmed_by/at.
- Every Stock In at the Super Admin stock gets a GRN (`MAINWH-GRN-000001`). The Super Admin's own entry is stock at once (confirmed by them). A Lab Officer entry waits: no stock movement yet, generated labels are quarantined. `POST /branch/stock-receipts/{grnNo}/confirm` (Warehouse Keeper only) adds the received quantity as stock on the confirm date; short lines keep the received quantity and a note, missing labels are written off. `GET /branch/stock-receipts` lists them; badges count waiting GRNs; trace finds GRN numbers.
- Lab Officer grants: stock view/create, products view, suppliers view/create; no sales. Only the Super Admin or the Warehouse Keeper sends stock out of the Super Admin stock.

## Lab report summaries (2026-10-12)

- Migration 1792300000000-LabReportSummaries. The same AI call that reads the 9 blood work values now also writes a clinical summary of the whole report: patient and report details, abnormal results with the lab ranges (high/low), normal findings by category, a 2–4 sentence overview, doctor review points and unclear values. It is saved on the patient (`lab_report_summaries`) and returned by read-report.
- `GET /branch/patients/{id}/report-summaries` and `DELETE .../report-summaries/{summaryId}`.

## AI report reading fix (2026-10-12)

- gemini-3.8-flash (and 3.7, flash-latest) hang on image + JSON schema requests; gemini-3.5-flash answers in about 3 s. Default GEMINI_MODEL is now gemini-3.5-flash, with GEMINI_FALLBACK_MODEL (default gemini-3.5-flash) tried when the main model times out (40 s) or fails on Google's side.
- 503 "high demand" and 500 are retried twice (after 2 s and 5 s); clearer messages for busy and timeout.

## Warehouse Keeper (2026-10-12)

- Migration 1792200000000-WarehouseKeeper adds the staff role warehouse_keeper. It lives only at the Super Admin stock (the only role allowed there); Store Keeper lives only in the Dispatch Department.
- Grants: stock view/create, inventory report, products and suppliers view. The keeper sees every stock request and transfer (the warehouse view has no branch filter), sends approved requests with Stock Out, cannot approve or reject. Badges for the keeper: approved requests to send, transfers not received.
- Stock request detail lists each transfer with who sent it, when, how much, and who received it.

## Trace by number, seller approves returns, stock out only on request (2026-10-12)

- `GET /branch/trace/{number}`: any invoice, return, stock request, transfer, discount request or write-off number (any case) with its details, items, linked numbers and the audit steps (who, when). Branches only see records of their branch (or shipped by the Dispatch Department).
- Online return checks now go to the admin of the branch that made the sale: `POST /branch/returns/{id}/items/{itemId}/approve|reject` (branch_admin of the selling branch; the Super Admin keeps `/admin/...`). The selling branch admin resolves directly. Badges count proposals for that admin.
- The Super Admin stock sends a Stock Out only with an approved `stockRequestId` (422 otherwise), only those products, at most the approved quantities. Tests use `tests/helpers/stock-requests.ts`.

## Online return approval (2026-10-12)

- Migration 1792100000000-ReturnApproval: return items keep the proposed outcome, who proposed it, when, and the note.
- Online returns: the dispatcher (now returns view+update) or branch staff check each item; the outcome is saved as a proposal and the stock does not move. `/admin/returns/{id}/items/{itemId}/approve` applies it (restock, damaged, expired, supplier, quarantine); reject clears it for a new check. Office returns resolve at once as before. The Super Admin resolves directly.
- The Dispatch Department sees returns of the orders it shipped; the Super Admin lists every branch without ?branchId= (`stage=inspect|approve` filter). Only the selling branch deletes a return or sets its refund.
- Badges: returns count items to check (branch, Dispatch Department) or proposals to approve (Super Admin).

## Sidebar badges (2026-10-12)

- `GET /branch/badges`: counts for stock requests, incoming transfers, write-offs, discount requests and returns to inspect. Super Admin counts what waits for them everywhere; a branch counts its own (Dispatch Department also counts returns of the orders it shipped).

## Write-off approval, staff overview, dispatch roles, request caps (2026-10-12)

- Migration 1792000000000-WriteOffApproval: write-offs have status pending/approved/rejected, the scanned labels, and who decided.
- A write-off by anyone but the Super Admin waits: `POST /branch/inventory/write-offs` (a list, one line per batch) or the batch write-off create it as pending; scanned labels become quarantined so they cannot be sold or dispatched. `/admin/write-offs/{id}/approve` takes the stock out then; reject puts the labels back. Pending unlabelled quantities count against the batch so a batch cannot be over-reported. Pending count at `/admin/write-offs/pending-count`.
- Staff list: the Super Admin gets every branch without ?branchId= (with the branch on each row); creating still needs a branch.
- Dispatch Department staff: only branch_admin, store_keeper, delivery_print and dispatcher (422 otherwise).
- A Stock Out answering a request cannot send more than approved minus already sent, per product.

## Stock requests, receipt approval, write-off list, numbers (2026-10-12)

- Migration 1791900000000-StockRequests.
- Stock requests (`/branch/stock-requests`): a branch or the Dispatch Department asks for Super Admin products (`/catalog`) with qty; number `<CODE>-SR-000001`. The Super Admin approves (optionally less per line) or rejects at `/admin/stock-requests/{id}/approve|reject`, then sends a Stock Out with `stockRequestId` (only to the branch that asked, only when approved).
- Transfers no longer reach the branch at once: each Stock Out to a branch gets a transfer number `<WAREHOUSE>-TR-000001` and waits. `/branch/incoming-stock` lists them; the branch admin (or dispatcher in the Dispatch Department) receives with `POST /branch/incoming-stock/{transferNo}/receive`, which creates the branch Stock In on the receiving date. Request status follows: approved → sent → received. Deleting an unreceived transfer just returns the stock. Existing transfers are marked received by the migration.
- Write-offs keep a record with number `<CODE>-WO-000001` and reason; `GET /branch/inventory/write-offs` lists them (all branches for the Super Admin). Dispatchers may write off (stock.update).
- Discount requests get `<CODE>-DR-000001`.
- Online catalog also returns the Dispatch Department categories.

## Discount requests (2026-10-12)

- New module discount-requests (migration 1791800000000-DiscountRequests): a branch asks for a discount on one product or bundle (qty, %, note); the Super Admin approves or rejects with a note (`/admin/discount-requests/{id}/approve|reject`, pending count at `/admin/discount-requests/pending-count`).
- A sale line with discountPercent needs an approved request (`items[].discountRequestId`) for the same item, the same %, and qty up to the approved qty. The request becomes used and links to the sale; editing the sale keeps it, dropping the line frees it. The Super Admin needs no request.
- Every create, cancel, approve and reject is in the audit log.

## Branch codes, emails, dispatch after verified payment (2026-10-12)

- Branch codes: 2–12 letters or digits with a dash between parts (LHR, LHR-00001), saved in capitals. Migration 1791700000000-BranchCodeFormat widens the column to 12 and replaces the check.
- One strict email rule (`emailInput`, `optionalEmailInput` in lib/validation) for staff, branches, company and doctors: a real domain with a dot, no double dots, trimmed and lower-cased.
- An online order is dispatched only when every payment on it is approved; otherwise 409 with the unverified payment ids.

## Reclaim orphan logins (2026-10-11)

- Creating staff with an email that already has a Supabase Auth login, but no staff profile (for example after the public schema was reset), reuses that login: new password, metadata and unblocked. A login that still has a profile stays a conflict.

## Online catalog from the Dispatch Department (done 2026-10-11)

- `GET /branch/sales/online-catalog` lists the Dispatch Department products with the stock still free (sellable stock minus orders waiting for dispatch). Search and category filters. Empty when there is no department.
- An online order may use Dispatch Department product ids directly. The branch does not need to hold the product; the Main Warehouse only sends it to the department.
- Sale, payments and refunds stay with the booking branch. Office sales still need branch stock.
- Test: a branch that never received the product books it online from the catalog, the free stock drops, and the dispatch takes it from the department.

## Dispatch Department (done 2026-10-11)

- **New branch kind `dispatch`.** There can be only one. A Super Admin creates it with `POST /admin/branches {kind:'dispatch'}`. Creating it moves every waiting online order to it.
- **New role `dispatcher`.** Grants: dashboard view, sales view/update, deliveryReport view, returns view, stock view, inventoryReport view, products view.
- **Migration `1791600000000-DispatchDepartment`:**
  - enum values `branch_kind.dispatch` and `staff_role.dispatcher`;
  - `sales.fulfillment_branch_id`.
- **Online sale while a Dispatch Department exists:**
  - The sale, its payments and returns stay with the booking branch.
  - `fulfillment_branch_id` points at the department.
  - The booking checks and reserves the department's stock, matched through `origin_product_id`. A product the department does not hold gives a 422.
  - Dispatch is allowed only from the department. It takes the labels and stock from the department.
  - Items of a dispatched order cannot change.
- **Branch stock:** reservations ignore orders fulfilled elsewhere. `inventory/stock` reports the department's reserved qty.
- **Department view:**
  - `deliveries`, `delivery-calendar` and `delivery-slips` list orders by fulfillment.
  - Items are mapped to the department's products, and each order carries its `branch`.
  - Slips use the department's address as sender.
- **Returns of fulfilled orders:**
  - Labels are taken from the department and restocked there.
  - The return record and refund stay with the branch.
- **Transfers:** the Main Warehouse can stock out to the department. The department cannot receive stock from other places or send stock out.
- **`/auth/me`:** returns `branch.kind` and `dispatchDepartmentId`.

## OpenAI for report reading (done 2026-10-10)

- `AI_PROVIDER` chooses `openai` or `gemini`, and defaults to openai when `OPENAI_API_KEY` is set.
- OpenAI uses the Responses API with `OPENAI_MODEL` (default gpt-5.4-mini), PDF as input_file and photos as input_image, a strict JSON schema, and low reasoning effort.
- Errors name the key to check (401) and report a missing balance (429).

## Gemini model update (done 2026-10-10)

- gemini-2.5-flash is closed to new keys, so the default is now gemini-3.8-flash with `thinkingLevel: low`, which keeps answers fast. Gemini 2 models use `thinkingBudget: 0`.
- Gemini failures are logged with their reason. A 404 tells you to change GEMINI_MODEL, and a 400/403 shows Google’s message.

## AI blood report reading (done 2026-10-10)

- `POST /branch/patients/:id/blood-work/read-report` takes a multipart "file" (PDF or image). It calls Gemini (`GEMINI_API_KEY`, `GEMINI_MODEL` defaulting to gemini-2.5-flash) with a JSON schema, and returns {testDate, results} for the known tests. Nothing is saved.
- Errors: 503 without a key, 400 for other file types, 502 when the AI fails or is rate limited.

## Appointment fee (done 2026-10-10)

- Migration `1791500000000-AppointmentFee` adds `appointments.fee`. Existing rows get the larger of the doctor fee and the amount already received.
- Create defaults the fee to the doctor fee, and update can change it.
- The DTO adds `fee`, `remainingAmount` and `paymentStatus` (paid / partial / unpaid).
- The patient-history report is open to `consultations.view`; doctors see only their own patients.

## Patient history report in posSoft order (done 2026-10-10)

- Rows carry `sr`, `patientCode` (PatID-n, by patient creation order) and `namePhone`. There is no doctor column.
- Numeric fields (age, BMI, MRS answers and scores, labs) default to 0.

## Symptom severity, consultation history (done 2026-10-10)

- `additional_symptoms` accepts `severity` {symptom: 0–3}.
- `GET /branch/consultations/:id/history` returns:
  - the other appointments of the patient (issues, remark, doctor);
  - every prescription, flagged `previous` or `thisVisit`;
  - `previousSymptoms` from the latest earlier visit.

## Blood work upsert by date (done 2026-10-09)

- `POST /branch/patients/:id/blood-work` updates the existing row when the same test already has a result on that date.
- The list returns one point per test and date (the latest).

## Referral patient name, link form defaults (done 2026-10-09)

- The referral section accepts `name`, which updates the patient like `dateOfBirth`, and returns it.
- The public link `form` carries `defaults` (patient name, age, city, country).

## Patient link intake form (done 2026-10-09)

- **Link tokens:** they now carry `appointmentId` and `issuedBy`, the staff member who copied the link. Older links stay history-only.
- **`GET /public/patient-history/:token`** adds:
  - `phone`;
  - `form`: appointmentNo, date, and the saved data of the basic_info, medical_history and additional_symptoms sections;
  - `resources`: the plans ticked Yes.
- **`PUT /public/patient-history/:token/sections/:key`** saves one of those three sections into the appointment's consultation, opening the consultation if needed. It uses the same validation as Remarks 2.0, and the audit records it as the issuing staff member.
- **`POST /public/patient-history/:token/medical-records`** takes multipart "data" ({type, note}) and "files", and adds a medical record or imaging entry to the appointment.

## No approval after cancel (done 2026-10-09)

- `POST /branch/sales/:id/payments/approve` returns 409 for a cancelled order.

## Refunds only from approved payments (done 2026-10-09)

- A refund (on a return or a cancelled order) can be at most the approved payments minus earlier refunds. If payments are still awaiting approval, the 422 says "Approve the payments first".

## Sales pending filter (done 2026-10-09)

- `GET /branch/sales?pending=true` returns sales that are not completed, leaving out cancelled and returned orders.

## Dispatch delivers, slips by sale ids (done 2026-10-09)

- Dispatching an online order sets `deliveryStatus` to delivered, with both `dispatchedOn` and `deliveredOn` set to the dispatch date.
- The `deliveryStatus=dispatched` filters on sales and deliveries match dispatched and delivered alike.
- `GET /branch/sales/delivery-slips?saleIds=a,b,c` returns slips for just those sales, at most 300.

## Appointment list: entered by (done 2026-10-08)

- `GET /branch/appointments` items carry `createdByName`, the staff member who entered the appointment.

## Delivery slips: office sales count as handed over (done 2026-10-08)

- With `dateBy=dispatched`, an office sale matches on its sale date, and its `dispatchedOn` is the sale date.

## Delivery slips for every branch (done 2026-10-08)

- A Super Admin without `branchId` gets slips from every branch, newest date first, then by branch code.
- Each slip has `branch` {code, name} and `dispatchedOn`, and its sender is its own branch.

## Stock report batches (done 2026-10-08)

- The stock report shows the movement batch (`product_batches.batch_no`) per row and drops the Manufactured column.

## Product size unit, warehouse label counts, balance without opening (done 2026-10-08)

- **Products:**
  - New `sizeUnit` field: g, kg, mg, ml, l, pcs, tablets, capsules, sachets. The default is g. Migration `1791400000000-ProductSizeUnit` adds the column.
  - Transfers copy the unit to the branch product.
  - The production loss report converts kg and mg to grams, and skips non-weight units.
- **Label batches (`items/batches`):**
  - Pieces the branch sent to other branches still count under its own product and batch.
  - New `inBranches` count. `sold` includes sales at the branches.
  - `items?includeSent=true` lists those pieces too, with `atBranch`.
- **Accounts balance report:** the summary table has no Opening column. The single-account ledger keeps its opening in the summary.

## Banks folded into account sheets, sale report by completed sale, slips by dispatch date (done 2026-10-08)

- **Banks:** the `/branch/banks` routes and the `banks` permission module are removed.
  - Account sheet create and update take `bankName`. An unknown name adds a bank to the branch, matched case-insensitively.
  - Update can also change `type` and `date`. Changing an account to cash clears its bank.
- **Sale products report (`/branch/reports/sale-products`):**
  - One row per completed sale, meaning paid with approved payments and handed over (office, or online dispatched or delivered).
  - Columns: Invoice, Date, Entry Date, Customer, Phone, City, Sale Type, Sale City, Products, Total Qty, Total Amount, Discount, After Discount, Received, Remaining, Payment, Account.
  - New filter: `customer` (name or phone). `patientCity` falls back to the patient's city.
- **Delivery slips:** `dateBy=dispatched` makes from/to the dispatch date. This replaces `dispatchedOn`.

## Phone check branch, completed sales filter (done 2026-10-08)

- `GET /branch/patients/check-phone` returns `branch`, the name of the branch where the patient was first added. The 409 on create names the branch too.
- `GET /branch/sales?completed=true` returns paid sales that are handed over: office sales, or online orders that are dispatched or delivered.

## Delivery slips: dispatched-on filter (done 2026-10-08)

- `GET /branch/sales/delivery-slips?dispatchedOn=YYYY-MM-DD` returns slips for the online orders dispatched that day, whatever day they were booked. Each slip item now carries `productId`.
- Test added in sales.test.ts.

## Sale payment approval, payment required, branch sales split (done 2026-10-07)

- **A sale needs a payment:** `CreateSale.payments` must have at least one payment.
- **Payment approval:**
  - `sale_payments` has `approved_at` and `approved_by` (migration `SalePaymentApproval`). Payments that existed before the migration count as approved.
  - A sale with any unapproved payment has `paymentStatus = awaiting_approval`, a new value in the enum. When every payment is approved it becomes unpaid, partial or paid as before.
  - Editing a payment's amount, method, account or date sends it back for approval.
- **`account_movements`:** only approved sale payments count toward the account balance.
- **`POST /branch/sales/{id}/payments/approve {paymentIds?}`:** needs the new permission `salePayments.update`. Branch admin and super admin have full access; the accountant gets view and update. Front desk and team manager cannot approve.
- **`GET /branch/sales`:** without a branch (Super Admin), `meta.byBranch` returns count, qty, total, received and remaining per branch.

## Inventory report per branch, sales due filter (done 2026-10-07)

- **Inventory report for the Super Admin stock (warehouse), without `toBranchId`:**
  - `perBranch` is `true`.
  - `branchSold` and `inBranch` add up every branch.
  - Each row has `branches[]`: what was sent to each branch, what that branch sold and what is left there. Branch products are matched by `origin_product_id`.
  - Before this change, Sold showed 0 here because the warehouse itself never sells.
- **`GET /branch/sales?due=true`:** returns only sales with money still to receive (`remaining > 0`).

## Online orders: book now, dispatch later (done 2026-10-07)

- **Problem:** an online order paid on Saturday leaves the store on Monday. Payments must be reported on Saturday and stock out on Monday.
- **Delivery statuses:** `pending` (awaiting dispatch), `dispatched`, `delivered`, `returned` and `cancelled`.
  - Sales get `dispatched_on`, `dispatched_by` and `delivered_on`.
  - Migration `OnlineDispatch` rebuilds the enum so it can run in one transaction. It moves online sales that were already posted to `dispatched`, with `dispatched_on` set to the sale date.
- **Booking (online create):**
  - No stock movement and no labels. The stock is booked, not taken.
  - `assertAvailable` checks sellable stock (not expired) minus what other awaiting online orders have booked. It locks the products with `FOR NO KEY UPDATE`.
  - Office sales and sale edits run the same check, so they cannot sell stock that is booked.
- **`POST /branch/sales/{id}/dispatch {date?, serials?}`:**
  - Scans the labels (`assertScanned`) and posts the stock movements on the dispatch date. Unlabelled stock goes FEFO.
  - The status becomes `dispatched`. The date cannot be before the order date.
- **`POST /branch/sales/{id}/delivery`:** now only takes `delivered` (sets `delivered_on`) or `returned`, and only after dispatch.
- **`POST /branch/sales/{id}/cancel {refund?}`:**
  - Only works while the order is pending. The booking is released.
  - An optional refund is saved as a completed return with no items (`returnsService.refundCancelledOrder`), so it lowers the account balance like any refund.
- **Returns:** blocked for online orders that were never dispatched.
- **Other changes:**
  - The sale type cannot change after saving.
  - Delivery slips skip cancelled orders.
- **New read endpoints:**
  - `GET /branch/sales/delivery-calendar?month=`: per order date, the counts by status and the amount, plus the orders dispatched on each day and all awaiting orders.
  - `GET /branch/sales/deliveries?date=&by=order|dispatch&status=`: the orders with their items, address and whether each item is labelled.
- **Stock balances:** include `reservedQuantity`.
- **Reports:** sales and payments use the order date. Stock reports use the movement date, which is the dispatch date.

## Account opening balance removed (done 2026-10-06)

- `account_sheets.opening_balance` was dropped (migration `DropAccountOpeningBalance`). posSoft has no such field.
- An account balance is now only its movements: sale and appointment payments (debit), journal lines and expenses, and refunds (credit, `sale_refund` in `account_movements`).
- The "Opening" column of the accounts balance report is still there. It is the balance before the chosen period.

## Product trail, label lookup and line discounts (done 2026-10-06)

- **Product ledger:** each movement now has `detail` (where it came from or went), plus the batch's `manufacturingDate` and `expiryDate`.
  - `detail` reads like: `From <supplier>`, `From Super Admin Stock`, `To <branch> · by <dispatcher>`, `Invoice <no> · <customer>`, `Return <no>`, `Purchase from <supplier>`, `Production batch <no>`.
  - The text is built in TypeScript, not SQL.
- **Label lookup:** `GET /branch/inventory/items/serial/{serial}?scope=all` lets the super_admin find a piece in any branch. Other roles still only see their own branch.
- **Line discounts:** sale items take `discountPercent` (0–100).
  - Each `sale_items` row stores `discount_percent` and `discount_amount` (migration `SaleItemDiscount`).
  - `line_total` is the amount after the line discount.
  - The sale subtotal is the sum of the line totals. The sale discount (percent or Auto) applies on top of it.
  - The bill shows each line's discount.

## Stock batches and sale screenshots (done 2026-10-06)

- **Stock out batches:** a stock out takes its batch from each scanned DSM label. Without labels, it takes the batch that expires first (FEFO). `StockOut.batches` lists the batches an entry took: batch no, mfg date, expiry date and qty.
- **Batch date edits:** editing a stock in with new mfg or expiry dates (`overwrite`) now copies the dates (`syncBatchDates`) to:
  - every stock in of that batch;
  - the copies of the batch in branches it was sent to (matched by `origin_product_id` and batch no);
  - their stock ins.
- **Product options** include `trackSerials`, so forms know which products are scanned.
- **Sale payment screenshots:** an online sale payment keeps up to 5 screenshots.
  - They are stored in the new table `sale_payment_proofs` (migration `SalePaymentProofs`). The migration copies the old single screenshot into it and drops the `proof_*` columns.
  - `proofIndexes` on create.
  - `POST …/proof` now adds screenshots instead of replacing.
  - `GET …/proofs/{proofId}/url` and `DELETE …/proofs/{proofId}`.
  - The payment DTO has `proofs[]`. `hasProof` and `proofOriginalName` are kept.

## Patient history links (done 2026-10-06)

This is posSoft "Copy Link", made safe. posSoft's link carried only base64 of the patient's name and phone, so anyone could build a link for another patient.

- `GET /branch/appointments/{id}/patient-link` returns a signed token for that appointment's patient.
  - It needs `consultations.view` and an appointment in the caller's branch.
  - The token is HMAC-SHA256 signed (`lib/signed-token.ts`) and expires after 30 days.
  - It holds no names or phone numbers, and it is not stored.
- `GET /public/patient-history/{token}` works without login. It returns:
  - the clinic name, phone and address;
  - the patient's name and city;
  - appointments;
  - prescriptions with their items;
  - blood work, BHRT and medical records.
    The response carries `Cache-Control: no-store`. It leaves out internal ids, phone numbers and staff ids.
- `GET /public/patient-history/{token}/files/{fileId}` returns a 5-minute signed URL. It only works for a file that belongs to the linked patient.
- A tampered or expired token returns 404 "This link is invalid or has expired".
- The signing key comes from `PATIENT_LINK_SECRET`. If that is not set, it is derived from the service role key.

## Performance pass (done 2026-10-05)

- Root cause: every query is one network round trip to Supabase in ap-south-1 (Mumbai), about 70 ms from Pakistan. Production also ran the function in `iad1` (Washington), which put about 250 ms of round trip on every query. `vercel.json` now sets `"regions": ["bom1"]`.
- `lib/perf.ts` adds a `Server-Timing` header to every response: `db` time with the query count, `app` time, and `total` time. It is exposed through CORS, so the browser DevTools Network → Timing tab shows it.
- Auth (`staffRepository.findByIdForAuth`) uses one QueryBuilder join. `findOne` with relations ran an extra DISTINCT query on every request.
- Dashboard KPIs run their independent queries with `Promise.all`. The SQL is unchanged.
- `paginate` runs the page query and the count in parallel. `toOneJoins` uses OFFSET/LIMIT instead of a DISTINCT id query; it is used for sales and stock documents.
- The sales list runs its totals and rows in parallel.
- EXPLAIN ANALYZE on Supabase shows index scans under 0.2 ms, so no new indexes were added.
- No duplicate API calls were found from the dashboard.

## B6e — Main Warehouse and transfers (done 2026-10-05)

Stock now flows **Factory → Main Warehouse → Branch → Sale**.

- **Main Warehouse:** `branches.kind` is `warehouse` or `branch` and replaces the old "head office" flag. The migration creates one warehouse (`MAINWH`, "Main Warehouse"). Only the Super Admin can open it: it cannot get staff, cannot be deactivated or deleted, and cannot sell (sale → 409). It comes first in `/admin/branches/options`, which now returns `kind`.
- **Transfer:** in the warehouse, a Stock Out with `toBranchId` moves the stock to that branch in the same transaction:
  - The branch product is found by `products.origin_product_id`, else by the same name (then linked), else copied with its category.
  - Every batch keeps its number, dates and cost. Each batch arrives as a branch Stock In with `transfer_out_id`, marked "From Main Warehouse".
  - Labelled pieces keep their DSM serial and only change branch, product and batch. Their history shows Received (warehouse) → Sent out → Received (branch).
- The branch cannot edit or delete a transferred Stock In. Cancelling the transfer (deleting the warehouse Stock Out) works only while the branch has not sold or moved any of it; the stock and pieces then return to the warehouse. A transfer cannot change product, quantity or branch afterwards.
- Branches cannot transfer, and the warehouse cannot transfer to itself.
- **Branches receive stock only from the Main Warehouse:** once a warehouse exists, a branch Stock In or a purchase entry that adds stock is a 409. The dashboard hides those buttons outside the warehouse.
- **Stock on the Stock Out line:** `GET /branch/inventory/stock` takes `productId`; Stock Out shows, under the chosen product, the stock on hand and every batch with its quantity and expiry.
- **The warehouse is not a branch:** `/admin/branches` lists only branches, and the dashboard branch breakdown leaves the warehouse out; it appears only in the branch switcher under its own heading. Branches cannot send stock out (409) and their menu has no Stock Out. The development seed no longer creates a Lahore branch: the Super Admin creates every branch.
- **Super Admin wording and view-only branches:** the warehouse is shown as **Super Admin Stock** (migration `SuperAdminStockName` renames it; transferred stock says "From Super Admin"). In a branch, the Super Admin only views: the dashboard hides every create, edit and delete action except branches, company, staff and doctors (stock work happens in Super Admin Stock). "Open branch dashboard" on a branch page opens that branch.
- **Report charts:** every report shows its main amount over time, and for the Super Admin across all branches a bar per branch; a Branch filter picks one branch.
- **Reports for the Super Admin:** reports no longer follow the branch switcher; they show every branch by default with a Branch filter on every report (product and other filters list the Super Admin Stock items, which match the branch products made from them). New **Branch stock** report (`/branch/reports/branch-stock`, like the posSoft inventory report): per branch and product, stock received from the Super Admin, sold, returned and now in the branch. Report prints with many columns use A4 landscape and a compact table; phone numbers are no longer formatted as amounts.
- **No "All branches" in the header:** the Super Admin always works inside a place; on login it is Super Admin Stock. There the dashboard, expiry alerts and View Sales cover every branch (the client sends no branchId for those while Super Admin Stock is selected). `GET /branch/sales` lists every branch for the Super Admin (with `branch`), and its product filter matches the branch products made from a Super Admin Stock product; opening a sale switches to its branch.
- **Inventory report filters like posSoft:** `supplierId` (stock in and purchases), `dispatcherId` and `toBranchId` (stock out), plus `branchSold` and `inBranch` for the chosen branch; the page adds Month, Supplier, Dispatcher and Stock To.
- **Labels by batch:** `GET /branch/inventory/items/batches` groups labelled pieces by product and batch (counts in stock, sold and other, first and last label; filters: search, product, batch, status). The Labels page opens on this view; a batch row expands into its pieces and prints its labels. `GET /branch/inventory/items` takes `withoutBatch=true`.
- **Expiry alerts:** `GET /branch/inventory/expiry-alerts?days=90` lists batches in stock that expire within 90 days (or already expired), soonest first. The Super Admin without a branch gets every branch and the Main Warehouse. Shown on the dashboard and the Stock page.
- **Dashboard:** the branch switcher shows the Main Warehouse on its own; in the warehouse, Patients & Care and Sales are hidden and Stock Out asks for "Transfer to branch"; branch Stock In marks transferred rows.
- Migration `MainWarehouse`, tested up, down, up and for drift.

**Verified:** lint, build and `npm test` (23 suites, 212 tests); a transfer, the Stock Out stock hint, the expiry alerts and the branch Stock In page driven in a browser.

---

## B6d — Labelled pieces: DSM serials (done 2026-10-05)

Added on request: the packs carry printed labels `DSM-000001`, `DSM-000002`, … and every physical piece is tracked.

- **Tables:** `inventory_items` (one row per piece: serial, product, batch, current branch, status, sale, stock out, return line) and `inventory_item_events` (the history of each piece). The sequence `inventory_item_serial_seq` numbers new labels; serials are unique across all branches. `products.track_serials` turns on the first time a product gets labels.
- **Statuses:** in_stock, sold, returned (awaiting inspection), quarantined, damaged, expired, supplier_returned, dispatched, written_off.
- **Stock In:** each line chooses labels `none`, `generate` (the system numbers one label per piece) or `existing` (packs already carry consecutive labels from `firstSerial`). A labelled product cannot be received without labels. Quantities are whole pieces. Overlapping labels are a 409 listing the clashes.
- **Labels already on the shelf:** `POST /branch/inventory/items/register` (product, batch, first label, count) labels stock that is on hand, up to the stock that has no label yet.
- **Sale:** `serials` on create and edit. A labelled product needs one scanned label per piece (422 `details.labels`); a label that is sold, of another product or branch, or of an expired batch is refused (422 `details.serials`). The stock comes from the scanned pieces' batches. Editing swaps pieces; deleting frees them.
- **Stock Out:** `serials` per line for labelled products; removing the entry brings the pieces back.
- **Returns:** labelled products need the returned labels, which must be sold on that sale. Each label becomes its own return line, so each piece is inspected on its own; restocking puts that exact piece back into its batch.
- **Production** of a labelled product numbers labels for the produced pieces. **Write-off** of a labelled batch takes the scanned labels. **Purchase entries** cannot add stock to a labelled product (use Stock In).
- Editing the product, quantity or batch of a stock entry of a labelled product is refused (delete and enter again). A stock in can be deleted only while none of its pieces has moved.
- **Endpoints:** `GET /branch/inventory/items`, `GET /branch/inventory/items/serial/:serial` (with history), `GET /branch/inventory/items/:itemId`, `POST /branch/inventory/items/register`, `GET /branch/inventory/products/:productId/serials`.
- **Locking:** the stock ledger now locks products `FOR NO KEY UPDATE`, so two receipts of the same product at the same moment no longer deadlock.
- **Dashboard:** Labels column on Stock In, a label print page (38×25 mm roll or A4 sheet, Code 128), scanning on Stock Out, POS, returns and write-off, a Labels page with each piece's history, label registration, and labels on the sale, return and product pages.
- Migration `SerialItems`, tested up, down, up and for drift.

**Important on go-live:** register the labels already stuck on packs **before** printing new labels from Stock In, so new numbers continue after the existing ones.

**Verified:** lint, typecheck, build and `npm test` (22 suites, 204 tests); Stock In with new labels, label printing, POS scanning, the label history and the product page driven in a browser.

---

## B6c — Product batches, expiry and FEFO (done 2026-10-05)

Added on request, from the piece-level tracking spec. The parts that fit this system are built at **batch level**. Per-piece serials (ITEM-000001), stock transfer between branches and printed labels are **not** built: without a label on each pack a serial cannot be read back at return time, and products are separate per branch.

- **Batches:** a new `product_batches` table (product, batch number, manufacturing date, expiry, supplier, purchase price), unique per product and batch number.
  - **Stock In** takes, per line, batch, manufacturing date, expiry and unit cost. A new batch number creates the batch; a repeated one adds to it (a different expiry is a 409; editing the stock-in entry corrects the batch). Dates need a batch number, and expiry cannot be before manufacturing.
  - **Production** (finished product) creates a batch named after the lab batch, with the production date as manufacturing date.
  - Purchase entries and older stock stay "no batch".
- **Ledger:** `stock_movements.batch_id`. Every movement now belongs to a batch (or none).
  - Sales, sale edits and stock outs that take stock are split across batches **FEFO**: the earliest expiry first, then old unbatched stock, then batches without expiry.
  - Sales and stock outs **never take an expired batch**. The 422 shortage then also reports `expired`.
  - Deleting or editing a document reverses into the same batches. Stock given back by a sale edit or a restocked return goes into the batches the sale took it from.
  - Concurrent receipts of the same new batch create one batch (the product row is locked).
- **Returns:** dispositions `quarantined` (held, decided later) and `expired` (written off). A return detail shows the batches the sale took (`soldBatches`) and where restocked items went (`restockedBatches`).
- **Endpoints:** `GET /branch/inventory/batches` (filters: product, search, status active/expiring/expired, inStockOnly), `GET /branch/inventory/batches/:batchId` (with every movement), `POST /branch/inventory/batches/:batchId/write-off` (`stock.update`; reason expired/damaged/lost/adjustment; an audited `adjustment` movement). `GET /branch/sales/:id` adds `batches`; stock balances add `expiredQuantity`; the product ledger adds `batchNo`.
- **Dashboard:** batch columns on Stock In, a "Batches & Expiry" page with batch history and write-off, batches on the product stock page and the sale page, expired stock on the Stock page, POS shows only sellable (not expired) stock, and the new return outcomes.
- Migration `ProductBatches`: the table with RLS, the new columns, the enum values and the `product_stock_balances` view with `expired_quantity`. Tested up, down, up and for drift.

**Verified:** lint, typecheck, build and `npm test` (21 suites, 191 tests) on the temporary local Postgres; the Stock In, Batches, batch detail, product stock and sale pages driven in a browser.

---

## B6b — Sale returns and product barcodes (done 2026-10-01)

Added on request; posSoft had only a "returned" status and no barcodes.

- **Barcodes:** `products.barcode` (the code printed on the pack), unique per branch. `GET /branch/products/barcode/:code` finds the scanned product (`products.view` or `stock.view`), and product search also matches barcodes.
- **Returns:** a new module, `/branch/returns`, with numbering `LHR-RET-000001`.
  - A return holds several products from one sale (part or all of it), a reason and a note. Quantities cannot exceed what is sold minus what was already returned (422 with `details.items`).
  - Returned goods do not go back into stock when they are received. Each item is inspected: **restocked** (a `sale_return` movement puts it back into stock), **damaged** (written off) or **supplier** (sent back). When every item is inspected the return is `completed`.
  - A return can be deleted only before any item is inspected.
  - An optional refund (amount, cash or online, the account it is paid from, date) cannot exceed the money received minus earlier refunds. It is set on creation or with `PUT /:id/refund`.
  - Refunds are credits in `account_movements`, so account balances drop. Dashboard revenue is net of refunds.
- **Sales:** marking an online sale `returned` now creates a pending return for everything still on the sale, instead of restocking straight away. A sale with returns cannot change its items or type, and cannot be deleted.
- **Permissions:** a new `returns` module.
  - Branch admin: everything.
  - Accountant, Front Desk and Team Manager: view and create.
  - Pharmacy and Store Keeper: view and update (inspection).
- Migration `ReturnsBarcodes`: two tables with RLS, the barcode column and index, and the `account_movements` view with refund rows. Tested up, down and for drift.
- **Fixed:** list search on camelCase columns (product batch, staff names, doctor name, account name, lab batch no) crashed with a 500 error. The search helper now maps them to their snake_case columns.

**Verified:** lint, typecheck and `npm test` (20 suites, 181 tests) on the temporary local Postgres.

---

## B6 — POS sales, payments and delivery (done 2026-09-30)

**Built** (migration `SalesPos`; RLS on every new table):

- **Sales:**
  - Invoice numbers are per branch (`LHR-000123`), taken from `document_sequences`.
  - Fields: patient (existing, or created inline), sale type office/online, sale city (defaults to the branch city), patient city snapshot, date and note.
  - Totals: subtotal, discount %, discount amount, total, received, remaining and payment status (unpaid/partial/paid).
  - Online sales also have a delivery status (pending/delivered/returned).
- **One transaction, everything on the server:**
  - Prices come from the product sale price. Client prices are ignored.
  - A bundle expands into its products at the bundle prices, keeping the bundle id on each line, as posSoft did.
  - Stock is checked with locked product rows. A shortfall gets 422 with `details.shortages`.
  - `sale` stock movements are written and payments inserted.
- **Discount:** a percentage, or posSoft's "Auto", which turns any unpaid part into the discount. The percent is then fixed, as posSoft's edit form does.
- **Editing:**
  - New items post only the difference as `sale_edit_adjust` movements.
  - Returning an online sale posts `sale_return`. A returned sale is final.
  - Delete reverses every movement and removes the payments.
  - Payments can be added, edited, given a proof or removed, and totals are recomputed each time. Everything is audited.
- **Front Desk / Team Manager:** they see all sales but change or delete only their own, as posSoft does.
- **Bill print data:** company and branch header, customer, items, totals, and cash/online payments.
- **Delivery slips** (delivery_print role): filters for customer, sale type, date range (today by default) and invoice-number range. The data is laid out two slips per page, and the "From" city is the branch (posSoft hard-coded Lahore).
- **List:** posSoft filters (entry by, customer, product, type, city, delivery and payment status, method, account, dates, invoice/patient search), with totals over every matching sale.

## B7 — Accounts, finance, reports and dashboard KPIs (done 2026-09-30)

**Built** (migration `AccountsReports`; RLS on every new table):

- **Journal** (posSoft General Entries):
  - `journal_entries` are numbered `LHR-JV-000001`; `journal_lines` each hold an account sheet or an expense category, a debit and a credit.
  - Debit must equal credit. The service checks it (422), and a deferred constraint trigger checks it in the database; posSoft never checked.
  - Edit replaces the lines. Branch Admin can edit and delete; the Accountant can view and create.
- **Expenses** (new; posSoft had none):
  - Expense categories and expenses (date, category, amount, paid-from account, note, private attachment).
  - Each expense posts its own journal entry: debit the category, credit the account. The entry follows the expense's edits and deletion.
- **`account_movements` view** (`security_invoker`, revoked from anon/authenticated): sale payments, appointment payments and journal lines per account. posSoft left appointment payments out.
- **Reports** (`/branch/reports/*`):
  - All take `format=csv`.
  - super_admin without `branchId` gets every branch, with a Branch column and a `byBranch` breakdown.
  - The reports: sale products, purchases, stock, appointments, appointment payments, doctor sales, patient history, finance, accounts balance and expenses.
  - The inventory report stays at `/branch/inventory/report` (B3).
  - Report details:
    - Doctor sales keeps posSoft's rule: sales, office and online, of patients who ever had an appointment with the doctor, whichever branch booked the sale. The commission is `doctors.commission_percent` (default 3%) instead of posSoft's hard-coded 3%/4%.
    - Accounts balance adds the opening balance and a brought-forward balance for a period. One account gives a dated ledger with a running balance.
    - Patient history gives one row per consultation: MRS items and scores, BMI, menopause stage, FSH/Estradiol/Total testosterone, treatments from the prescription, and still-on-treatment.
- **Dashboard** (`/branch/dashboard`), shaped by the role's permissions:
  - Patient and product counts.
  - Today and this month: sales (bills, qty, revenue) and appointments (count, amount). Doctors see only their own.
  - Revenue split, pending online deliveries, stock in/out and the low-stock count.
  - Yearly monthly series for sales, appointments and product quantities.
  - super_admin without `branchId` also gets a per-branch breakdown.
- **Roles:**
  - Buy, stock and patient-history reports: Branch Admin and Accountant, as in posSoft.
  - Doctor sales: also doctors, for their own sales.
  - Sale products: anyone with `sales.view`.
  - Finance and accounts: `accounts.view`. Expenses: `expenses.view`.

**Verified (B6 + B7)**

- lint and typecheck are clean. `npm test` passes 176/176.
- Both migrations ran on Supabase with no drift. RLS is on for all 8 new tables, with no policies. Both views are `security_invoker` and anon cannot select them.

## B5 — Consultation, clinical records and prescriptions (done 2026-09-30)

The field list was confirmed in `docs/CLINICAL_FIELDS.md` (decisions D1–D13 accepted as proposed).

**Built** (migration `ConsultationsPrescriptions`; RLS on every new table):

- **Consultations** (posSoft "Appointment Remarks"): one per appointment. `POST /branch/appointments/:id/consultation` opens it, or returns the one already open.
  - Each posSoft tab is a section in `consultation_sections` (`jsonb`), saved on its own with `PUT /:id/sections/:key` and validated by its own Zod schema:
    - basic_info, follow_up, medical_history, mrs_scale
    - additional_symptoms, imaging_results, clinical_assessment, referral, plans
  - Server-side rules:
    - BMI and category are computed from weight (kg) and height (decimal feet).
    - MRS scores (somatic, psychological, urogenital, total, %, severity) are computed and never stored.
    - The conditional required fields posSoft meant to enforce are enforced; hidden values are cleared.
    - "Not answered" is stored as `null`.
  - basic_info updates the patient's name, age, city and country, as posSoft does, with an audit entry. referral updates the date of birth.
  - "Top 3 things", "Major complaint" and "Current medications" are stored once per consultation and shared by medical_history and follow_up (D6).
  - Which sections apply:
    - follow_up is only for follow up visits.
    - referral opens once "Referred to specialist" is ticked in clinical_assessment.
    - `availableSections` tells the UI which tabs to show.
  - Other endpoints: list, detail, status (open/completed), delete (Branch Admin), referral-letter data, and MRS history per patient.
- **Blood work** (`blood_work_results`): one row per test (FSH, Estradiol, Testosterone free/total, DHEA-S, Vit D3, TSH, Ferritin, B12), with the posSoft unit as default. Results can be listed as rows and chart series, corrected and removed.
- **BHRT** (`bhrt_status_log`): on, off, recommended or other, with date, note and appointment. The newest entry sets `patients.bhrt_status`; other maps to none.
- **Medical records:** full CRUD, with type medical_record or imaging, several private files, and files added or removed later. Booking a B4 appointment uses the same service.
- **Prescriptions:**
  - `prescription_items_catalog` is per branch. `npm run seed` seeds it with 168 items from posSoft, and new branches get it on creation:
    - the 92 items on the current form, with the dose split from the label and "How to Use" as the default instructions;
    - legacy lab columns, the 42 prescription symptoms and the previous-template items, all inactive.
    - `code` holds the posSoft column name for the B9 migration.
  - A prescription (`PRE#<no>`) has patient, doctor, optional consultation, date, diagnosis, notes per section, plan of treatment, follow-up date and `template_version`.
  - `prescription_items` copy the catalog name, dose and instructions; each can be overridden, and custom items are allowed.
  - Editing replaces the item list. Create, update and delete are audited.
  - `GET /:id/print` returns the print data grouped in posSoft order with the section notes and a signed doctor-signature URL.
  - Doctors write and see only their own prescriptions. Only the Branch Admin deletes them and manages the catalog.
- **Doctor signature** (D11): an image in the private `doctor-signatures` bucket, used on prints instead of posSoft's hardcoded ids.
- **Patient timeline:** `GET /branch/patients/:id/timeline` returns consultations with their sections, prescriptions (if the role may see them), blood work, BHRT and medical records for this branch. super_admin without `branchId` sees every branch.
- **Roles (D1):** Front Desk and Team Manager fill every consultation section and clinical record but cannot see or write prescriptions. Doctors have their own consultations and prescriptions. Branch Admin has everything.

**Verified**

- lint and typecheck are clean. `npm test` passes 156/156.
- The migration ran on Supabase with no drift. `storage:setup` created `doctor-signatures`. `npm run seed` added the 168 catalog items to LHR. RLS is on for all 7 new tables, with no policies.

## B4 — Patients, doctors and appointments (done 2026-09-30)

**Built** (migration `PatientsDoctorsAppointments`; RLS on every new table):

- **Patients** (`patients`, was `customers`) are global, with `created_in_branch_id`:
  - The phone is normalised to +92 (`phone_normalized`). `phone_last9` is unique among live patients, which keeps posSoft's "last 9 digits" duplicate rule. A duplicate gets 409 with the existing patient in `details.patient`.
  - The endpoints are list, options, check-phone, cities (posSoft city suggestions), get, create, edit and delete.
  - The list without `search` shows patients created in, or visiting, this branch. With `search` (name, phone or city) it finds any patient, so a returning patient from another branch can be booked.
  - `GET /:id/summary` returns the profile plus only this branch's appointments, payments and medical records (only their own for a doctor).
  - Delete is blocked while the patient has appointments.
  - `bhrt_status` (none/on/off/recommended) is stored now; B5 adds the BHRT log that updates it.
- **Doctors** (`doctors`): each is linked to a doctor-role staff login and a branch, and has a display name, phone, email, details, consultation fee and status.
  - Create either makes the login in the same step, as posSoft did (`account`, rolled back if the doctor insert fails), or links an existing doctor-role staff member (`staffId`).
  - Other endpoints: `/options` (active doctors only, for booking), `/me` for the signed-in doctor, and `/:id/slots?date=` (posSoft's list of booked times while booking).
- **Appointments:**
  - Fields: `APP#<appointmentNo>`, patient, patient city snapshot (posSoft `app_pat_city`), doctor, date, time from/to, mode online/physical, visit new/followup, issues, remark, status booked/completed/cancelled, and source dashboard/app.
  - Overlapping times for the same doctor are rejected with 409 and `details.conflicts`. As in posSoft, every non-deleted appointment counts, cancelled ones included. The doctor row is locked, so two bookings cannot race.
  - Booking can create the patient inline, add payments with screenshots, and add a medical record with files, all in one transaction. Uploads are removed if it fails.
  - Filters are posSoft's: date range, doctor, patient, status, mode, visit type, entry by, BHRT status, booking date, and search by APP#, name or phone.
  - Other endpoints: calendar (at most 62 days), edit (overlap checked again), and `POST /:id/status` (posSoft "Remarks": status, remark and screenshots).
  - Delete also removes the appointment's payments, as posSoft did.
- **Payments** (`appointment_payments`):
  - cash or online, amount, date and the receiving account sheet; online payments also have the sender bank, account title and number, and a screenshot in the private `payment-proofs` bucket.
  - posSoft deleted and re-inserted payments on every appointment edit. Here they are separate records that can be added, edited, given a proof or deleted, each with an audit log entry.
  - `GET /branch/appointment-payments` is posSoft's payment report: one row per appointment with the total of its matching payments, and `meta.totalAmount`. Filters: month, date range, method, account sheet, doctor, patient, mode, city, status and BHRT status.
- **Medical records** (`medical_records` + `medical_record_files`, private `medical-records` bucket) are created at booking. B5 adds full management. Downloads are always short-lived signed URLs, issued after an access check.
- **Roles, as posSoft:**
  - Front Desk / Team Manager and Doctor can add, edit and delete patients, appointments and payments. posSoft shows edit and delete to these panels; the "own records only" rule in posSoft applies to sales, so it comes in B6.
  - Doctors see and book only their own appointments.
  - Accountant: view and create only.
  - Doctor management is for the Branch Admin; the accountant can only link existing staff.

**Verified**

- lint and typecheck are clean. `npm test` passes 135/135.
- The migration ran on Supabase with no schema drift. `storage:setup` created `payment-proofs` and `medical-records` (private). RLS is on for all 7 new tables, with no policies.

## B2 — Master data (done 2026-09-30)

**Built** (migration `MasterDataAndStockLedger`; every table branch-owned, with RLS):

- **Categories:** CRUD, options, image upload. The name is unique per branch, case-insensitive (posSoft's "already added" check). Delete is blocked while products use the category.
- **Products:**
  - CRUD, options, image upload to the public `product-images` bucket, at `<branchId>/<productId>/<uuid>.<ext>`.
  - `sku` is unique per branch. `batchNo` is posSoft's "Gram" label; `sizeGrams` is its numeric value, used for production loss.
  - `unit`, `lowStockThreshold` (default 10, as posSoft) and `salePrice`.
  - Creating a product no longer takes a first purchase entry; stock is received afterwards (purchase entry or Stock In).
- **Purchase entries** (`product_purchase_entries`, was `product_details`):
  - List, add ("Add Stock"), correct and remove. These are history: never delete-and-reinsert.
  - Each entry posts a `purchase_in` stock movement. A correction reverses it and re-posts; a removal reverses it.
  - `salePrice` follows the most recently added entry's price (posSoft `ORDER BY prod_det_id DESC`).
- **Bundles:** rows in `bundle_items` instead of CSV. `totalPrice` = Σ price × qty, computed on the server. Every product in a bundle must be from the same branch.
- **Suppliers:** type `supplier` / `dispatcher`, with a type filter on list and options.
- **Banks and account sheets:**
  - `type` is cash or bank; a bank account requires `bankId` (in posSoft, "sheet type" held the bank id).
  - `openingBalance` defaults to 0. A bank cannot be deleted while account sheets use it.
- **Shared infrastructure:**
  - `branchScopedRepository`: every query is scoped by branch, and save/create reload the row so numeric fields are always `Decimal`.
  - `mountBranchCrud` / `registerCrudDocs`: standard routes and OpenAPI docs.
  - multer upload helpers (type and size checks); `npm run storage:setup`.
  - Money is serialised as `"1500.00"`, quantities as `"20.000"`.
- **Roles:**
  - Branch Admin: full access.
  - Accountant: view + create only (posSoft shows edit/delete to admin only; the plan said full, but posSoft wins).
  - Store Keeper and Pharmacy: read products and suppliers. Front Desk: read products and bundles.

## B3 — Inventory ledger, stock in/out and manufacturing (done 2026-09-30)

**Built** (migration `InventoryManufacturing` plus the ledger from B2):

- **Stock ledger** (`stock_movements`):
  - Append-only: a DB trigger rejects UPDATE and DELETE. Corrections are reversing rows (`reversal_of_id`) dated like the original.
  - Every write locks the affected product rows (`FOR UPDATE`) and refuses to take any product below zero (422 with a `shortages` list).
- **`product_stock_balances` view** (`security_invoker`, revoked from anon/authenticated): quantity per product plus `is_low_stock`.
- **Stock In / Stock Out:**
  - One entry per item, as posSoft did. Create accepts JSON, or multipart with a `data` JSON field plus `files`; the files are shared by every item, as in posSoft.
  - The party type is checked: Stock In takes a supplier, Stock Out a dispatcher. `destination` is free text.
  - Edit reverses and re-posts; delete reverses. Both write an audit log.
  - Attachments go to the private `stock-files` bucket: add, signed download URL, remove.
- **Inventory:**
  - `GET /branch/inventory/stock`: balances, with low stock first and a filter.
  - `GET /branch/inventory/report`: per product, opening / purchased / stock in / manufactured / stock out / sold / returned / adjusted / closing for a date range.
  - `GET /branch/inventory/products/:id/ledger`: dated in/out rows with a running balance.
  - The posSoft hardcoded sales cutoff and per-office split are gone: there is one ledger per branch.
- **Manufacturing:**
  - Material categories: name unique per branch, case-insensitive.
  - Materials: minimum and bare minimum, and a first receipt on create.
  - Material receipts (was `materials_details`): place falcon/pharmacy, reversible edits.
  - `material_movements`: an append-only ledger with location `store` or `lab`.
  - Lab transfer (store keeper, "Material Out → Pharmacy Lab"): store − / lab +. The lab batch number is unique.
  - Production (pharmacy, "Material Out → Finished Product"): picks a lab batch and takes lab −. An optional product + quantity posts `manufacturing_in` stock, which posSoft never did.
  - Posted batches cannot be edited, as in posSoft. Delete reverses everything, and a lab batch cannot be deleted while a production uses it.
  - Recipes are rows (`recipe_items`) with an optional quantity.
- **Reports:**
  - Material report: store or lab location; in / out / opening / closing; the posSoft alerts (below bare minimum, below minimum) with a filter.
  - Finished goods: material used, finished qty (production output plus stock-ins with the same batch, as posSoft), size, loss g and loss %.
- **Permissions:** `manufacturing` is split into `labTransfers` (store keeper) and `production` (pharmacy), matching the two posSoft screens.

**Verified (B2 + B3)**

- lint and typecheck are clean. `npm test` passes 111/111 (temporary local Postgres 18, fake Supabase).
- A test fails if any public table lacks RLS or any view lacks `security_invoker`.
- All 4 migrations ran on Supabase, and `storage:setup` created the buckets there. RLS is on for every table (no policies); the view is `security_invoker`; anon cannot select it.
- End-to-end on real Supabase: super admin login → `/auth/me` → branches → branch stock → token refresh all return 200.

## B1 — Branches, staff, roles and auth (done 2026-09-30)

**Built**

- **Tables** (migration `BranchesStaffAuth`, RLS enabled on every table, no policies):
  - `branches`: code is unique among non-deleted rows, with a format check (e.g. LHR); at most one head office; status active/inactive.
  - `company_info`: global, at most one live row (singleton unique index).
  - `staff_profiles`:
    - `id` = the Supabase auth user id, with an FK to `auth.users` ON DELETE CASCADE (Supabase only).
    - Postgres enum `staff_role` holds the 9 roles. A CHECK makes `branch_id` NULL only for super_admin.
    - Username and email are unique and stored lowercase.
    - `must_change_password` and `last_login_at` columns.
  - `audit_logs`: branch, actor, action, entity, entity id, before/after jsonb, ip.
- **Permissions:** `src/lib/permissions.ts` is the role → permission matrix, built from each posSoft role folder's menu:
  - Accountant: the admin menu without Employees, with view + create only (posSoft shows edit/delete to admin only).
  - Front Desk and Team Manager: the `users/` menu. Doctor: the `doctor/` menu. Pharmacy and Store Keeper: their own menus. Delivery Print: delivery slips only.
- **Auth:**
  - `POST /auth/login` accepts a username OR an email (as posSoft did) and returns the Supabase session plus the profile, branch and permissions.
  - Also `POST /auth/refresh`, `GET/PATCH /auth/me` (own profile) and `POST /auth/change-password` (checks the current password).
  - Login attempts are rate limited (20 per 15 minutes).
  - The `authenticate` middleware loads the staff profile: no profile, inactive staff or inactive/deleted branch → 401 (changed from 403 on 2027-01-02).
- **Super Admin:**
  - `/admin/branches`: CRUD, options, activate, deactivate. Delete is refused while the branch still has staff.
  - `POST /admin/branches/:id/admin` creates the Branch Admin: Supabase user + profile in one step, and deletes the auth user again if the profile insert fails.
  - `GET/PUT /admin/company-info`.
- **Staff:** `/branch/staff` for the Branch Admin's own branch, or any branch for super_admin with `?branchId=`.
  - List (search, role/status filter, paging), get, create, edit, reset password, activate, deactivate, soft delete.
  - A branch admin can manage every branch role except branch_admin and super_admin. Nobody can change their own account here.
  - Deactivating or deleting also bans the Supabase login.
  - Every change writes an audit log.
- **Seeds** (idempotent):
  - `npm run seed`: company info (from the posSoft `company_info` row) and the Lahore head-office branch (LHR).
  - `npm run seed:super-admin`: reads SUPER_ADMIN_EMAIL/PASSWORD.
- **Cleanup:** all code comments removed, as the user asked.

**Verified**

- lint, typecheck, and `npm test` 72/72 (temporary local Postgres 18, fake Supabase).
- The migration ran on the Supabase project. The `auth.users` FK, RLS (no policies) and CHECK constraints are present there. The seed created LHR and company info.
- `migration:generate` reports no drift locally.

**For the user**

- Fill `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`, `SUPER_ADMIN_EMAIL` and `SUPER_ADMIN_PASSWORD` in `.env`, then run `npm run seed:super-admin`. Login and staff creation need these keys.
- Real Supabase login has not been tried yet, because the keys are not set.

## B0 — Project setup (done 2026-09-30)

**Built**

- Node 22+ / Express 5 / TypeScript strict (CommonJS) project, with ESLint (flat config, typescript-eslint) and Prettier.
- Zod-validated env (`src/config/env.ts`), with `.env.example` listing every variable.
- TypeORM 1.x with one `AppDataSource` (`synchronize: false`, SSL, small pool for the Supabase session pooler).
  The migrations table is `typeorm_migrations`.
- `BaseEntity` (uuid id, timestamps, created/updated/deleted by, soft delete) and `BranchScopedEntity` (`branchId`).
- Decimal transformer plus `moneyColumn()` (numeric 12,2) and `quantityColumn()` (numeric 12,3), backed by decimal.js.
- `withTransaction()` (joins an outer transaction when one is passed) and `repo(entity, em?)`.
- First migration: `CREATE EXTENSION IF NOT EXISTS pgcrypto`.
- HTTP: the `{ data, meta? }` / `{ error: { code, message, details?, requestId } }` envelopes, `AppError`,
  a central error handler (Postgres unique → 409, FK → 400/409, not-null/check/format → 400), a 404 handler,
  and pagination, search and sort helpers.
- Middleware:
  - `requestId`, `validate` (Zod → `req.valid`), `authenticate`, `requireRole`, `branchScope`.
  - `authenticate` verifies Supabase tokens now. It gets its staff lookup through `setAuthContextResolver`, which B1 plugs in.
- Also in place:
  - helmet, a CORS allowlist and a rate limit on `/api`.
  - pino logging.
  - Supabase admin client and storage helpers (upload, signed URL, remove).
- OpenAPI from Zod (`@asteasolutions/zod-to-openapi`): served at `/api/docs` and `/api/docs/openapi.json`, and exported by `npm run openapi:export`.
- `GET /api/v1/health`, which runs `select 1`.
- Jest + ts-jest + supertest:
  - Global setup runs the migrations on `TEST_DATABASE_URL` and refuses to run if it equals `DATABASE_URL`.
  - Each suite truncates all tables.
  - 30 tests: health, middleware (auth, roles, branch scope, validation, error mapping), pagination, decimals and transactions.
- Seed runner (`npm run seed`). No seeds are registered yet; B1 adds the Lahore branch.
- Docs: CLAUDE.md, BUSINESS_FLOW.md, POSSOFT_ANALYSIS.md, API.md, openapi.json.

**Verified:** lint, typecheck and `npm test` pass (30/30) against a local Postgres 18 test database (temporary, outside the project). `migration:run`, `migration:show`, `migration:generate`, `build`, `start`, `dev` and `seed` were all run.

**Not done / for the user**

- Fill `.env` with real Supabase values (the session pooler URI, service role key and anon key) and a separate test DB URL.
- Run `npm run migration:run` against Supabase. It has not been run against a hosted project yet.
- `npm run seed:super-admin` and the permission matrix come in B1.
