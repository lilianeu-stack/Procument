# Master Changes Applied to `development`

## Merge details

- Merge commit: `c799c40ccb259092774685cbcf273233a8492e6a`
- Source branch: `origin/master`
- Merged into: `development`
- Verified: `origin/master` (`220e3ad`) is fully merged into current `HEAD`
- Total changes from master: **33 files, 459 insertions, 343 deletions**

Master commits received:

```text
220e3ad fixing the errors found in the forms
0103961 Merge branch 'master' of https://github.com/lilianeu-stack/Procument
a3c9f7e fixing the errors found in the forms
```

## Full diff

- Complete patch: `MASTER_CHANGES.patch`
- File summary: `MASTER_CHANGES_FILES.txt`

## Changes by area

### 1. Notifications

**Backend**
- `backend/database/schema.sql`
  - Added `dismissed_at` to `notification_read_receipts`.
- `backend/src/config/db.js`
  - Adds `dismissed_at` migration automatically when missing.
- `backend/src/routes/notifications.js`
  - Added `DELETE /notifications` endpoint to delete all notifications.
- `backend/src/services/notification-service.js`
  - Added `dismissAllNotifications()`.
  - Personal notifications are deleted; shared/broadcast notifications are hidden per user using `dismissed_at`.
  - `getNotification`, `listNotifications`, and `countNotifications` ignore dismissed broadcasts.
- `backend/test/notification-service.test.js`
  - New test for delete-all behavior.

**Frontend**
- `frontend/src/notifications/NotificationsPage.jsx`
  - Added **Delete all** button.
- `frontend/src/App.jsx`
  - Added `deleteAllNotifications` API action.

### 2. Good Received Notes / Supervisor signatures

- `frontend/src/components/portals/SupervisorGoodsReceipts.jsx`
  - GRNs show as a compact list.
  - Full GRN document and signature upload now open in a modal via **View**.
- `frontend/src/App.jsx`
  - Added API helpers:
    - `getSupervisorGoodsReceipts`
    - `signSupervisorGoodsReceipt`
    - `getPendingProcurementSignatures`
    - `getReceiptsAwaitingReviewerForward`
    - `onSignProcurementGRN`
  - Loads pending procurement signatures for admin/procurement.
  - Added request-received/processing breadcrumbs and header reference tracking.
- `frontend/src/utils/access.js`
  - Added Supervisor page `Good Received Notes` with `review GoodsReceipt` permission.
- `frontend/src/utils/roleNavigation.js`, `frontend/src/components/layout/Sidebar.jsx`
  - Added `Good Received Notes` to Supervisor navigation.

### 3. Documents for Payment and navigation updates

- `frontend/src/pages/FinancePaymentDocumentsPage.jsx`
  - Existing Finance payment documents page wired into access/navigation/App.
- `frontend/src/utils/access.js`
  - Added `PAYMENT_DOCUMENTS_PAGE = 'Documents for payment'`.
- `frontend/src/App.jsx`
  - Renders the Finance payment documents page for Finance.
- `frontend/src/components/layout/Sidebar.jsx`, `frontend/src/utils/roleNavigation.js`
  - Added `Documents for payment` links.
  - Moved `Goods receipts` under INVENTORY for Admin/Procurement.
  - Procurement navigation now includes Inventory and Administration groups.
  - Finance navigation order adjusted.
- `frontend/src/pages/AdminPages.jsx`
  - Permissions error box text color changed to black.
- `frontend/src/App.jsx`
  - Updating a user's permissions refreshes the current user's permissions immediately.

### 4. RFQs and Committee quotations

- `frontend/src/pages/RfqsPage.jsx`
  - Committee quotations panel now supports title search and Pending/Submitted filter.
  - Submitted decisions can be viewed in the modal with status, decision, reason, and submitter.
  - RFQ status filter includes `Completed`.
  - Supplier responses display in official document sections.
  - Added shared `ViewButton` usage.
  - Removed `committeeMembers` prop from `CommitteeReviewModal`.
  - Committee decision submission updates local state immediately instead of reloading.
  - Item comments no longer fall back to overall supplier notes.

### 5. Requester workflow cleanup

- Removed `My Request History` page from:
  - `frontend/src/utils/access.js`
  - `frontend/src/utils/roleNavigation.js`
  - `frontend/src/components/layout/Sidebar.jsx`
  - `frontend/src/App.jsx`
  - `frontend/src/components/portals/RequesterDashboard.jsx`
  - `frontend/src/components/portals/RoleBasedDashboard.jsx`
  - `frontend/src/components/portals/RequesterRequests.jsx`
  - `frontend/src/components/portals/PortalPlaceholder.jsx`
- `frontend/src/components/portals/RequesterRequests.jsx`
  - Now only serves `My Procurement Requests`.
- `frontend/src/components/portals/RequestDetail.jsx`
  - Removed Official form button/modal.
  - Removed Forwarding history section.
  - Removed Print header/button; keeps Download PDF and Download Excel.

### 6. UI consistency fixes

- `frontend/src/components/portals/PaymentWorkspace.jsx`
  - Improved faded text colors to solid black for emergency payment form.
- `frontend/src/pages/FinancePaymentDocumentsPage.jsx`
  - Empty-state icon/text colors changed to solid black.
- `frontend/src/components/ui/Breadcrumbs.jsx`
  - Breadcrumb separator changed to solid black.
- `frontend/src/pages/AdminPages.jsx`
  - Error text contrast fixed.

### 7. Backend cleanup

- Deleted `backend/src/scripts/cleanup-user-data.js`.
- Removed `cleanup:user-data` npm script from `backend/package.json`.
- Removed related test expectations in:
  - `backend/test/export-security.test.js`
  - `backend/test/procurement-review.test.js`
  - `backend/test/procurement-goods-review.test.js`

### 8. Tests updated/added

- Added: `backend/test/notification-service.test.js`
- Updated:
  - `frontend/test/access.test.js`
  - `frontend/test/dashboard-layout.test.js`
  - `frontend/test/form-popup.test.js`
  - `frontend/test/multi-role-navigation.test.js`
  - `frontend/test/notification-system.test.js`
  - `frontend/test/procurement-ui.test.js`
  - `frontend/test/supplier-grn.test.js`

## How to view changes in terminal

Use `--no-pager` so Git does not stop at `(END)`:

```powershell
git --no-pager show c799c40 --stat
git --no-pager diff 01d9d46..220e3ad
git --no-pager diff 01d9d46..220e3ad -- frontend/src/pages/RfqsPage.jsx
```

If you are already at `(END)`, press `q` to exit the pager.
