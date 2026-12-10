CREATE TABLE IF NOT EXISTS industries (
 id INT PRIMARY KEY AUTO_INCREMENT, slug VARCHAR(100) NOT NULL UNIQUE, name VARCHAR(120) NOT NULL
);
CREATE TABLE IF NOT EXISTS categories (
 id INT PRIMARY KEY AUTO_INCREMENT, industry_id INT NOT NULL REFERENCES industries(id),
 slug VARCHAR(100) NOT NULL UNIQUE, name VARCHAR(120) NOT NULL
);
CREATE TABLE IF NOT EXISTS brands (
 id INT PRIMARY KEY AUTO_INCREMENT, name VARCHAR(120) NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS series (
 id INT PRIMARY KEY AUTO_INCREMENT, brand_id INT NOT NULL REFERENCES brands(id),
 category_id INT NOT NULL REFERENCES categories(id), name VARCHAR(120) NOT NULL,
 UNIQUE (brand_id, category_id, name)
);
CREATE TABLE IF NOT EXISTS sources (
 id INT PRIMARY KEY AUTO_INCREMENT, url VARCHAR(700) NOT NULL, title VARCHAR(255) NOT NULL,
 verified_on DATE NOT NULL, UNIQUE(url)
);
CREATE TABLE IF NOT EXISTS models (
 id INT PRIMARY KEY AUTO_INCREMENT, series_id INT NOT NULL REFERENCES series(id),
 slug VARCHAR(140) NOT NULL UNIQUE, model_number VARCHAR(120) NOT NULL,
 name VARCHAR(160) NOT NULL, summary TEXT NOT NULL, attributes JSON NOT NULL,
 source_id INT NOT NULL REFERENCES sources(id), published BOOLEAN NOT NULL DEFAULT FALSE,
 UNIQUE (series_id, model_number)
);
CREATE TABLE IF NOT EXISTS parts (
 id INT PRIMARY KEY AUTO_INCREMENT, brand_id INT NOT NULL REFERENCES brands(id),
 part_number VARCHAR(120) NOT NULL, name VARCHAR(160) NOT NULL, description TEXT NOT NULL,
 source_id INT NOT NULL REFERENCES sources(id), published BOOLEAN NOT NULL DEFAULT FALSE,
 UNIQUE(brand_id, part_number)
);
CREATE TABLE IF NOT EXISTS fitments (
 id INT PRIMARY KEY AUTO_INCREMENT, model_id INT NOT NULL REFERENCES models(id),
 part_id INT NOT NULL REFERENCES parts(id), quantity SMALLINT UNSIGNED NOT NULL,
 serial_from VARCHAR(64) NULL, serial_to VARCHAR(64) NULL,
 source_id INT NOT NULL REFERENCES sources(id), verified BOOLEAN NOT NULL DEFAULT FALSE,
 CHECK (quantity > 0), CHECK ((serial_from IS NULL) = (serial_to IS NULL)),
 INDEX(model_id, part_id)
);
CREATE TABLE IF NOT EXISTS documents (
 id INT PRIMARY KEY AUTO_INCREMENT, kind VARCHAR(80) NOT NULL,
 source_id INT NOT NULL REFERENCES sources(id), UNIQUE(kind,source_id)
);
CREATE TABLE IF NOT EXISTS model_documents (
 model_id INT NOT NULL REFERENCES models(id), document_id INT NOT NULL REFERENCES documents(id),
 PRIMARY KEY(model_id,document_id)
);
CREATE TABLE IF NOT EXISTS series_documents (
 series_id INT NOT NULL REFERENCES series(id), document_id INT NOT NULL REFERENCES documents(id),
 PRIMARY KEY(series_id,document_id)
);
CREATE TABLE IF NOT EXISTS organizations (
 id INT PRIMARY KEY AUTO_INCREMENT, name VARCHAR(150) NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
 id INT PRIMARY KEY AUTO_INCREMENT, email VARCHAR(254) NOT NULL UNIQUE, password_hash VARCHAR(200) NOT NULL
);
CREATE TABLE IF NOT EXISTS memberships (
 user_id INT NOT NULL REFERENCES users(id), org_id INT NOT NULL REFERENCES organizations(id),
 role ENUM('owner','technician','engineer','catalog_manager') NOT NULL, PRIMARY KEY(user_id,org_id)
);
CREATE TABLE IF NOT EXISTS sessions (
 token_hash CHAR(64) PRIMARY KEY, user_id INT NOT NULL REFERENCES users(id),
 org_id INT NOT NULL REFERENCES organizations(id), csrf CHAR(64) NOT NULL, expires_at DATETIME NOT NULL,
 INDEX(expires_at)
);
CREATE TABLE IF NOT EXISTS assets (
 id INT PRIMARY KEY AUTO_INCREMENT, org_id INT NOT NULL REFERENCES organizations(id),
 model_id INT NOT NULL REFERENCES models(id), name VARCHAR(150) NOT NULL,
 location VARCHAR(150) NOT NULL, serial_number VARCHAR(64) NOT NULL, INDEX(org_id)
);
CREATE TABLE IF NOT EXISTS kits (
 id INT PRIMARY KEY AUTO_INCREMENT, org_id INT NOT NULL REFERENCES organizations(id),
 model_id INT NOT NULL REFERENCES models(id), name VARCHAR(150) NOT NULL, serial_number VARCHAR(64) NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, INDEX(org_id)
);
CREATE TABLE IF NOT EXISTS kit_items (
 kit_id INT NOT NULL REFERENCES kits(id), fitment_id INT NOT NULL REFERENCES fitments(id),
 quantity SMALLINT UNSIGNED NOT NULL, PRIMARY KEY(kit_id,fitment_id), CHECK(quantity > 0)
);
CREATE TABLE IF NOT EXISTS rate_limits (
 bucket CHAR(64) PRIMARY KEY, window_id BIGINT NOT NULL, hits INT NOT NULL
);

INSERT IGNORE INTO industries (slug,name) VALUES ('commercial-laundry','Commercial laundry');
INSERT IGNORE INTO categories (industry_id,slug,name)
SELECT id, templates.slug, templates.name FROM industries JOIN (
 SELECT 'commercial-washers' AS slug, 'Commercial washers' AS name
 UNION ALL SELECT 'washer-extractors','Washer-extractors'
 UNION ALL SELECT 'tumble-dryers','Commercial tumble dryers'
 UNION ALL SELECT 'stack-dryers','Stack dryers'
 UNION ALL SELECT 'stack-washer-dryers','Stack washer-dryers'
 UNION ALL SELECT 'tunnel-washers','Industrial tunnel washers'
 UNION ALL SELECT 'extractors','Industrial extractors'
 UNION ALL SELECT 'flatwork-ironers','Flatwork ironers'
 UNION ALL SELECT 'folding-machines','Folding machines'
 UNION ALL SELECT 'payment-systems','Laundry payment systems'
 UNION ALL SELECT 'chemical-dispensing','Chemical dispensing equipment'
 UNION ALL SELECT 'water-heating','Water heating equipment'
 UNION ALL SELECT 'water-treatment','Water treatment equipment'
 UNION ALL SELECT 'ventilation','Laundry ventilation equipment'
) AS templates ON industries.slug = 'commercial-laundry';

CREATE TABLE IF NOT EXISTS access_requests (
 id INT PRIMARY KEY AUTO_INCREMENT, email VARCHAR(254) NOT NULL, organization VARCHAR(150) NOT NULL,
 audience ENUM('owner','technician','engineer','catalog_manager') NOT NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(email,audience)
);
CREATE TABLE IF NOT EXISTS work_orders (
 id INT PRIMARY KEY AUTO_INCREMENT, asset_id INT NOT NULL REFERENCES assets(id),
 summary VARCHAR(200) NOT NULL, status ENUM('reported','in_progress','completed') NOT NULL DEFAULT 'reported',
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS work_order_events (
 id INT PRIMARY KEY AUTO_INCREMENT, order_id INT NOT NULL REFERENCES work_orders(id),
 user_id INT NOT NULL REFERENCES users(id), status ENUM('reported','in_progress','completed') NOT NULL,
 note VARCHAR(1000) NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS locations (
 id INT PRIMARY KEY AUTO_INCREMENT, org_id INT NOT NULL REFERENCES organizations(id),
 name VARCHAR(150) NOT NULL, business_type VARCHAR(32) NOT NULL,
 address_line_1 VARCHAR(180) NOT NULL, address_line_2 VARCHAR(100) NOT NULL,
 city VARCHAR(100) NOT NULL, region VARCHAR(100) NOT NULL, postal_code VARCHAR(24) NOT NULL,
 country VARCHAR(100) NOT NULL, office_phone VARCHAR(40) NOT NULL,
 services JSON NOT NULL, amenities JSON NOT NULL, other_offerings VARCHAR(400) NOT NULL,
 INDEX(org_id)
);
ALTER TABLE assets ADD COLUMN IF NOT EXISTS location_id INT NULL REFERENCES locations(id);

CREATE TABLE IF NOT EXISTS brand_profiles (
 brand_id INT PRIMARY KEY REFERENCES brands(id), source_id INT NOT NULL REFERENCES sources(id),
 coverage ENUM('manufacturer','service','historical') NOT NULL
);
CREATE TABLE IF NOT EXISTS model_serial_ranges (
 model_id INT NOT NULL REFERENCES models(id), serial_from VARCHAR(64) NOT NULL,
 serial_to VARCHAR(64) NOT NULL, is_demo BOOLEAN NOT NULL DEFAULT FALSE,
 source_id INT NULL REFERENCES sources(id), PRIMARY KEY(model_id,serial_from,serial_to,is_demo),
 CHECK (is_demo = 1 OR source_id IS NOT NULL)
);
ALTER TABLE assets MODIFY COLUMN model_id INT NULL,
 ADD COLUMN IF NOT EXISTS nameplate_brand_id INT NULL REFERENCES brands(id),
 ADD COLUMN IF NOT EXISTS nameplate_series VARCHAR(120) NULL,
 ADD COLUMN IF NOT EXISTS nameplate_model VARCHAR(120) NULL,
 ADD COLUMN IF NOT EXISTS equipment_notes VARCHAR(1000) NULL;

CREATE TABLE IF NOT EXISTS series_sources (
 series_id INT PRIMARY KEY REFERENCES series(id),
 source_id INT NOT NULL REFERENCES sources(id),
 kind ENUM('series','product_line','legacy') NOT NULL
);

INSERT IGNORE INTO categories(industry_id,slug,name)
 SELECT id,'garment-presses','Commercial garment presses and finishers' FROM industries WHERE slug='commercial-laundry';
INSERT IGNORE INTO categories(industry_id,slug,name)
 SELECT id,'dry-cleaning-machines','Commercial dry-cleaning machines' FROM industries WHERE slug='commercial-laundry';
INSERT IGNORE INTO categories(industry_id,slug,name)
 SELECT id,'garment-conveyors','Laundry and garment conveyors' FROM industries WHERE slug='commercial-laundry';
INSERT IGNORE INTO categories(industry_id,slug,name)
 SELECT id,'flatwork-feeders','Commercial flatwork feeders' FROM industries WHERE slug='commercial-laundry';

CREATE TABLE IF NOT EXISTS model_media (
 model_id INT PRIMARY KEY REFERENCES models(id), source_id INT NOT NULL REFERENCES sources(id),
 asset_path VARCHAR(250) NULL
);
CREATE TABLE IF NOT EXISTS part_media (
 part_id INT PRIMARY KEY REFERENCES parts(id), source_id INT NOT NULL REFERENCES sources(id),
 asset_path VARCHAR(250) NULL
);
ALTER TABLE parts ADD COLUMN IF NOT EXISTS part_type VARCHAR(80) NULL;
ALTER TABLE fitments MODIFY COLUMN quantity SMALLINT UNSIGNED NULL,
 ADD COLUMN IF NOT EXISTS part_system VARCHAR(100) NULL,
 ADD COLUMN IF NOT EXISTS application_note VARCHAR(255) NULL,
 ADD COLUMN IF NOT EXISTS kit_eligible BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE fitments ADD COLUMN IF NOT EXISTS diagram_source_id INT NULL REFERENCES sources(id);
ALTER TABLE model_media ADD COLUMN IF NOT EXISTS label VARCHAR(160) NULL;
ALTER TABLE part_media ADD COLUMN IF NOT EXISTS label VARCHAR(160) NULL;
ALTER TABLE model_media ADD COLUMN IF NOT EXISTS preview_url VARCHAR(700) NULL;
CREATE TABLE IF NOT EXISTS model_maintenance (
 model_id INT NOT NULL REFERENCES models(id), task VARCHAR(140) NOT NULL, cadence VARCHAR(100) NOT NULL,
 guidance VARCHAR(500) NOT NULL, source_id INT NOT NULL REFERENCES sources(id), sort_order INT NOT NULL,
 PRIMARY KEY(model_id,task)
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE memberships MODIFY role ENUM('owner','technician','engineer','catalog_manager','guest','staff','accountant','manager','accounting') NOT NULL;
ALTER TABLE brands ADD COLUMN IF NOT EXISTS description TEXT NULL,
 ADD COLUMN IF NOT EXISTS website VARCHAR(700) NULL;
ALTER TABLE series ADD COLUMN IF NOT EXISTS description TEXT NULL,
 ADD COLUMN IF NOT EXISTS website VARCHAR(700) NULL;
ALTER TABLE parts ADD COLUMN IF NOT EXISTS is_kit BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE part_media ADD COLUMN IF NOT EXISTS preview_url VARCHAR(700) NULL;
CREATE TABLE IF NOT EXISTS catalog_risks (
 id INT PRIMARY KEY AUTO_INCREMENT, model_id INT NOT NULL REFERENCES models(id),
 title VARCHAR(140) NOT NULL, details TEXT NOT NULL, source_id INT NOT NULL REFERENCES sources(id)
);
CREATE TABLE IF NOT EXISTS part_manufacturers (
 part_id INT NOT NULL REFERENCES parts(id), brand_id INT NOT NULL REFERENCES brands(id),
 manufacturer_number VARCHAR(120) NOT NULL, PRIMARY KEY(part_id,brand_id)
);
CREATE TABLE IF NOT EXISTS catalog_kit_components (
 kit_id INT NOT NULL REFERENCES parts(id), part_id INT NOT NULL REFERENCES parts(id),
 quantity SMALLINT UNSIGNED NOT NULL, PRIMARY KEY(kit_id,part_id),
 CHECK (kit_id <> part_id), CHECK (quantity > 0)
);
CREATE TABLE IF NOT EXISTS part_prices (
 id INT PRIMARY KEY AUTO_INCREMENT, part_id INT NOT NULL REFERENCES parts(id),
 supplier VARCHAR(150) NOT NULL, amount DECIMAL(13,2) UNSIGNED NOT NULL,
 currency CHAR(3) NOT NULL, observed_on DATE NOT NULL, source_id INT NULL REFERENCES sources(id),
 INDEX(part_id,observed_on)
);
CREATE TABLE IF NOT EXISTS workspace_invites (
 token_hash CHAR(64) PRIMARY KEY, org_id INT NOT NULL REFERENCES organizations(id),
 email VARCHAR(254) NOT NULL, role ENUM('guest','staff','accountant','manager','owner','accounting') NOT NULL,
 created_by INT NOT NULL REFERENCES users(id), expires_at DATETIME NOT NULL, INDEX(expires_at)
);
ALTER TABLE brands ADD COLUMN IF NOT EXISTS logo_url VARCHAR(700) NULL,
 ADD COLUMN IF NOT EXISTS manufacturer VARCHAR(160) NULL;
ALTER TABLE series ADD COLUMN IF NOT EXISTS picture_url VARCHAR(700) NULL;
CREATE TABLE IF NOT EXISTS catalog_mcp_tokens (
 token_hash CHAR(64) PRIMARY KEY, label VARCHAR(100) NOT NULL,
 user_id INT NOT NULL REFERENCES users(id), expires_at DATETIME NOT NULL,
 created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, INDEX(user_id)
);
CREATE TABLE IF NOT EXISTS catalog_mcp_clients (
 client_id CHAR(64) PRIMARY KEY, secret_hash CHAR(64) NOT NULL,
 label VARCHAR(100) NOT NULL, redirect_uri VARCHAR(700) NOT NULL,
 created_by INT NOT NULL REFERENCES users(id)
);
ALTER TABLE catalog_mcp_tokens ADD COLUMN IF NOT EXISTS client_id CHAR(64) NULL REFERENCES catalog_mcp_clients(client_id);
CREATE TABLE IF NOT EXISTS catalog_mcp_authorizations (
 request_hash CHAR(64) PRIMARY KEY, client_id CHAR(64) NOT NULL REFERENCES catalog_mcp_clients(client_id),
 challenge CHAR(43) NOT NULL, state VARCHAR(512) NOT NULL,
 user_id INT NULL REFERENCES users(id), code_hash CHAR(64) NULL UNIQUE, expires_at DATETIME NOT NULL,
 INDEX(expires_at)
);

ALTER TABLE assets ADD COLUMN IF NOT EXISTS price_paid DECIMAL(13,2) UNSIGNED NULL,
 ADD COLUMN IF NOT EXISTS tax_paid DECIMAL(13,2) UNSIGNED NULL,
 ADD COLUMN IF NOT EXISTS purchased_on DATE NULL,
 ADD COLUMN IF NOT EXISTS purchase_currency CHAR(3) NOT NULL DEFAULT 'USD',
 ADD COLUMN IF NOT EXISTS maintenance_start DATE NULL;
UPDATE assets SET maintenance_start=UTC_DATE() WHERE maintenance_start IS NULL;
CREATE TABLE IF NOT EXISTS asset_maintenance (
 asset_id INT NOT NULL REFERENCES assets(id), task VARCHAR(140) NOT NULL,
 completed_on DATE NULL, next_due DATE NULL, PRIMARY KEY(asset_id,task)
);

CREATE TABLE IF NOT EXISTS location_valuations (
 location_id INT PRIMARY KEY REFERENCES locations(id),
 scenario JSON NOT NULL,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS catalog_vendors (
 id INT PRIMARY KEY AUTO_INCREMENT, name VARCHAR(150) NOT NULL UNIQUE,
 capabilities SET('manufactures_parts','assembles_kits','sells_parts','sells_kits') NOT NULL,
 website VARCHAR(700) NULL, contact_name VARCHAR(150) NULL, email VARCHAR(254) NULL,
 phone VARCHAR(50) NULL, region VARCHAR(120) NULL, notes TEXT NOT NULL, active BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE TABLE IF NOT EXISTS model_sales_volume (
 model_id INT PRIMARY KEY REFERENCES models(id), units_sold INT UNSIGNED NOT NULL,
 region VARCHAR(120) NOT NULL, period_from DATE NOT NULL, period_to DATE NOT NULL,
 evidence VARCHAR(700) NOT NULL, estimated BOOLEAN NOT NULL DEFAULT FALSE,
 CHECK (period_to >= period_from)
);
CREATE TABLE IF NOT EXISTS repair_kit_targets (
 kit_id INT NOT NULL REFERENCES parts(id), model_id INT NOT NULL REFERENCES models(id),
 market VARCHAR(120) NULL, as_of DATE NULL, units_low INT UNSIGNED NULL, units_high INT UNSIGNED NULL,
 coverage_low DECIMAL(5,2) UNSIGNED NULL, coverage_high DECIMAL(5,2) UNSIGNED NULL,
 basis ENUM('installed','sales') NOT NULL DEFAULT 'installed', evidence VARCHAR(700) NULL,
 PRIMARY KEY(kit_id,model_id)
);
CREATE TABLE IF NOT EXISTS repair_kit_quotes (
 id INT PRIMARY KEY AUTO_INCREMENT, kit_id INT NOT NULL REFERENCES parts(id),
 part_id INT NULL REFERENCES parts(id), vendor_id INT NOT NULL REFERENCES catalog_vendors(id),
 unit_cost DECIMAL(13,2) UNSIGNED NOT NULL, min_order INT UNSIGNED NULL,
 lead_days SMALLINT UNSIGNED NULL, observed_on DATE NOT NULL, evidence VARCHAR(700) NULL,
 INDEX(kit_id,part_id)
);
CREATE TABLE IF NOT EXISTS repair_kit_competitors (
 id INT PRIMARY KEY AUTO_INCREMENT, kit_id INT NOT NULL REFERENCES parts(id),
 seller VARCHAR(150) NOT NULL, product VARCHAR(150) NOT NULL,
 amount DECIMAL(13,2) UNSIGNED NOT NULL, observed_on DATE NOT NULL, url VARCHAR(700) NOT NULL, INDEX(kit_id)
);
ALTER TABLE repair_kit_targets ADD COLUMN IF NOT EXISTS warranty_low DECIMAL(5,2) UNSIGNED NULL,
 ADD COLUMN IF NOT EXISTS warranty_high DECIMAL(5,2) UNSIGNED NULL;
CREATE TABLE IF NOT EXISTS repair_kit_plans (
 kit_id INT PRIMARY KEY REFERENCES parts(id), batch_size INT UNSIGNED NOT NULL, CHECK (batch_size > 0)
);

ALTER TABLE parts ADD COLUMN IF NOT EXISTS marketing_sku VARCHAR(120) NULL;
CREATE UNIQUE INDEX IF NOT EXISTS parts_marketing_sku ON parts(marketing_sku);
CREATE TABLE IF NOT EXISTS supplier_connections (
 vendor_id INT PRIMARY KEY REFERENCES catalog_vendors(id),
 transport ENUM('manual','feed','edi','api') NOT NULL DEFAULT 'manual',
 customer_name VARCHAR(150) NULL, provisioning_status VARCHAR(500) NOT NULL,
 docs_url VARCHAR(700) NULL, secret_ref VARCHAR(120) NULL
);
CREATE TABLE IF NOT EXISTS dropship_products (
 part_id INT PRIMARY KEY REFERENCES parts(id), enabled BOOLEAN NOT NULL DEFAULT FALSE,
 category ENUM('drum','motor','heating_element','blower_assembly') NOT NULL
);
CREATE TABLE IF NOT EXISTS supplier_warehouses (
 id INT PRIMARY KEY AUTO_INCREMENT, vendor_id INT NOT NULL REFERENCES catalog_vendors(id),
 warehouse_code VARCHAR(100) NOT NULL, postal_code CHAR(5) NULL,
 latitude DECIMAL(9,6) NULL, longitude DECIMAL(9,6) NULL, evidence_url VARCHAR(700) NOT NULL,
 UNIQUE(vendor_id,warehouse_code)
);
CREATE TABLE IF NOT EXISTS dropship_zip_centroids (
 postal_code CHAR(5) PRIMARY KEY, locality VARCHAR(120) NOT NULL,
 latitude DECIMAL(9,6) NOT NULL, longitude DECIMAL(9,6) NOT NULL, evidence_url VARCHAR(700) NOT NULL
);
CREATE TABLE IF NOT EXISTS supplier_offers (
 id INT PRIMARY KEY AUTO_INCREMENT, part_id INT NOT NULL REFERENCES dropship_products(part_id),
 vendor_id INT NOT NULL REFERENCES supplier_connections(vendor_id), supplier_sku VARCHAR(120) NOT NULL,
 warehouse_id INT NULL REFERENCES supplier_warehouses(id),
 reference_price DECIMAL(13,2) UNSIGNED NULL, reference_url VARCHAR(700) NULL,
 dealer_cost DECIMAL(13,2) UNSIGNED NULL, customer_price DECIMAL(13,2) UNSIGNED NULL,
 stock_qty INT UNSIGNED NULL, handling_days SMALLINT UNSIGNED NULL, checked_at DATETIME NULL,
 service ENUM('parcel','pallet','unknown') NOT NULL DEFAULT 'unknown',
 fulfillment ENUM('supplier_dropship') NOT NULL DEFAULT 'supplier_dropship',
 enabled BOOLEAN NOT NULL DEFAULT FALSE, UNIQUE(part_id,vendor_id,supplier_sku)
);
CREATE TABLE IF NOT EXISTS supplier_fitment_claims (
 offer_id INT NOT NULL REFERENCES supplier_offers(id), model_id INT NOT NULL REFERENCES models(id),
 reference VARCHAR(700) NOT NULL, recorded_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(offer_id,model_id)
);
CREATE TABLE IF NOT EXISTS supplier_freight_quotes (
 id INT PRIMARY KEY AUTO_INCREMENT, offer_id INT NOT NULL REFERENCES supplier_offers(id),
 warehouse_id INT NOT NULL REFERENCES supplier_warehouses(id),
 postal_code CHAR(5) NOT NULL, quantity SMALLINT UNSIGNED NOT NULL,
 service ENUM('parcel','pallet') NOT NULL, accessorials CHAR(3) NOT NULL,
 freight DECIMAL(13,2) UNSIGNED NULL, arrival_from DATE NULL, arrival_to DATE NULL,
 checked_at DATETIME NOT NULL, expires_at DATETIME NOT NULL, quotation_ref VARCHAR(150) NOT NULL,
 INDEX(offer_id,postal_code,quantity,accessorials,checked_at)
);
CREATE TABLE IF NOT EXISTS supplier_quote_requests (
 id INT PRIMARY KEY AUTO_INCREMENT, org_id INT NOT NULL REFERENCES organizations(id),
 user_id INT NOT NULL REFERENCES users(id), part_id INT NOT NULL REFERENCES dropship_products(part_id),
 offer_id INT NULL REFERENCES supplier_offers(id), model_id INT NULL REFERENCES models(id),
 serial_number VARCHAR(64) NULL, postal_code CHAR(5) NOT NULL, quantity SMALLINT UNSIGNED NOT NULL,
 service ENUM('parcel','pallet') NOT NULL, accessorials CHAR(3) NOT NULL, notes VARCHAR(1000) NOT NULL,
 status ENUM('requested','reviewing','quoted','closed') NOT NULL DEFAULT 'requested',
 response VARCHAR(1500) NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS dropship_cart_lines (
 id INT PRIMARY KEY AUTO_INCREMENT, org_id INT NOT NULL REFERENCES organizations(id),
 offer_id INT NOT NULL REFERENCES supplier_offers(id), model_id INT NOT NULL REFERENCES models(id),
 serial_number VARCHAR(64) NOT NULL, postal_code CHAR(5) NOT NULL, quantity SMALLINT UNSIGNED NOT NULL,
 service ENUM('parcel','pallet') NOT NULL, accessorials CHAR(3) NOT NULL,
 UNIQUE(org_id,offer_id,model_id,serial_number,postal_code,service,accessorials)
);
CREATE TABLE IF NOT EXISTS supplier_orders (
 id INT PRIMARY KEY AUTO_INCREMENT, vendor_id INT NOT NULL REFERENCES supplier_connections(vendor_id),
 request_key CHAR(64) NOT NULL UNIQUE, request_hash CHAR(64) NOT NULL,
 mode ENUM('sandbox') NOT NULL DEFAULT 'sandbox',
 status ENUM('submitting','acknowledged','needs_reconcile','shipped','return_requested','returned') NOT NULL,
 snapshot JSON NOT NULL, vendor_reference VARCHAR(150) NULL, tracking VARCHAR(150) NULL,
 return_reference VARCHAR(150) NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE supplier_offers MODIFY reference_url VARCHAR(1500) NULL,
 ADD COLUMN IF NOT EXISTS reference_checked_on DATE NULL;

ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at DATETIME NULL,
 ADD COLUMN IF NOT EXISTS totp_secret VARCHAR(180) NULL,
 ADD COLUMN IF NOT EXISTS totp_pending VARCHAR(180) NULL,
 ADD COLUMN IF NOT EXISTS totp_counter BIGINT UNSIGNED NULL;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS plan_status VARCHAR(32) NOT NULL DEFAULT 'legacy',
 ADD COLUMN IF NOT EXISTS stripe_customer VARCHAR(100) NULL UNIQUE,
 ADD COLUMN IF NOT EXISTS stripe_subscription VARCHAR(100) NULL UNIQUE,
 ADD COLUMN IF NOT EXISTS stripe_checkout VARCHAR(100) NULL,
 ADD COLUMN IF NOT EXISTS stripe_checkout_attempt CHAR(64) NULL,
 ADD COLUMN IF NOT EXISTS stripe_attempt_seats SMALLINT UNSIGNED NULL,
 ADD COLUMN IF NOT EXISTS stripe_attempt_at DATETIME NULL,
 ADD COLUMN IF NOT EXISTS setup_paid TINYINT NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS staff_seats SMALLINT UNSIGNED NOT NULL DEFAULT 0;
ALTER TABLE memberships MODIFY role ENUM('owner','technician','engineer','catalog_manager','guest','staff','accountant','manager','accounting') NOT NULL;
ALTER TABLE workspace_invites MODIFY role ENUM('guest','staff','accountant','manager','owner','accounting') NOT NULL;
UPDATE memberships SET role='accounting' WHERE role='accountant';
UPDATE workspace_invites SET role='accounting' WHERE role='accountant';
CREATE TABLE IF NOT EXISTS account_tokens (
 token_hash CHAR(64) PRIMARY KEY, user_id INT NOT NULL REFERENCES users(id),
 purpose ENUM('verify','reset','mfa') NOT NULL, expires_at DATETIME NOT NULL,
 context VARCHAR(400) NULL, INDEX(user_id,purpose), INDEX(expires_at)
);
CREATE TABLE IF NOT EXISTS stripe_events (
 id VARCHAR(100) PRIMARY KEY, received_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS store_assessments (
 id INT PRIMARY KEY AUTO_INCREMENT, location_id INT NOT NULL REFERENCES locations(id),
 recorded_by INT NOT NULL REFERENCES users(id), recorded_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 ratings JSON NOT NULL, score DECIMAL(5,2) NOT NULL, machines_online SMALLINT UNSIGNED NOT NULL,
 machines_total SMALLINT UNSIGNED NOT NULL, notes VARCHAR(1200) NOT NULL,
 INDEX(location_id,id), CHECK(score BETWEEN 0 AND 100), CHECK(machines_online<=machines_total)
);
CREATE TABLE IF NOT EXISTS store_improvements (
 id INT PRIMARY KEY AUTO_INCREMENT, location_id INT NOT NULL REFERENCES locations(id),
 category VARCHAR(32) NOT NULL, title VARCHAR(180) NOT NULL, estimated_cost DECIMAL(11,2) UNSIGNED NOT NULL,
 rating_gain TINYINT UNSIGNED NOT NULL, completed_at DATETIME NULL,
 INDEX(location_id,completed_at,id), CHECK(rating_gain BETWEEN 1 AND 100)
);
CREATE TABLE IF NOT EXISTS store_checklists (
 location_id INT NOT NULL REFERENCES locations(id), shift ENUM('opening','closing') NOT NULL,
 items JSON NOT NULL, photo_required BOOLEAN NOT NULL DEFAULT FALSE,
 PRIMARY KEY(location_id,shift)
);
CREATE TABLE IF NOT EXISTS store_checklist_assignments (
 id INT PRIMARY KEY AUTO_INCREMENT, location_id INT NOT NULL REFERENCES locations(id),
 shift ENUM('opening','closing') NOT NULL, items JSON NOT NULL, photo_required BOOLEAN NOT NULL,
 assigned_to INT NOT NULL REFERENCES users(id), assigned_by INT NOT NULL REFERENCES users(id),
 assigned_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, due_on DATE NOT NULL,
 completed_at DATETIME NULL, canceled_at DATETIME NULL, completion_notes VARCHAR(1200) NULL,
 INDEX(location_id,id), INDEX(location_id,assigned_to,id)
);
CREATE TABLE IF NOT EXISTS store_checklist_photos (
 id INT PRIMARY KEY AUTO_INCREMENT, assignment_id INT NOT NULL REFERENCES store_checklist_assignments(id),
 content_type VARCHAR(20) NOT NULL, image MEDIUMBLOB NOT NULL, INDEX(assignment_id,id)
);

ALTER TABLE assets ADD COLUMN IF NOT EXISTS support_code CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL UNIQUE,
 ADD COLUMN IF NOT EXISTS uptime_started_at DATETIME NULL;
UPDATE assets SET uptime_started_at=UTC_TIMESTAMP() WHERE uptime_started_at IS NULL;
CREATE TABLE IF NOT EXISTS machine_customer_reports (
 order_id INT PRIMARY KEY REFERENCES work_orders(id), asset_id INT NOT NULL REFERENCES assets(id),
 submission_id CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 kind ENUM('problem','refund') NOT NULL, details VARCHAR(1000) NOT NULL, customer_email VARCHAR(254) NULL,
 UNIQUE(asset_id,submission_id)
);
CREATE TABLE IF NOT EXISTS machine_report_notifications (
 order_id INT PRIMARY KEY REFERENCES work_orders(id), attempts INT UNSIGNED NOT NULL DEFAULT 0,
 next_attempt_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 lease_token CHAR(64) NULL, lease_until DATETIME NULL, sent_at DATETIME NULL,
 INDEX(sent_at,next_attempt_at)
);
CREATE TABLE IF NOT EXISTS machine_downtime (
 id INT PRIMARY KEY AUTO_INCREMENT, asset_id INT NOT NULL REFERENCES assets(id),
 started_at DATETIME NOT NULL, ended_at DATETIME NULL,
 started_by INT NOT NULL REFERENCES users(id), ended_by INT NULL REFERENCES users(id),
 reason VARCHAR(200) NOT NULL,
 active_asset INT AS (IF(ended_at IS NULL,asset_id,NULL)) PERSISTENT,
 UNIQUE(active_asset), INDEX(asset_id,started_at),
 CHECK(ended_at IS NULL OR ended_at>=started_at)
);

ALTER TABLE locations ADD COLUMN IF NOT EXISTS finance_currency CHAR(3) NOT NULL DEFAULT 'USD',
 ADD COLUMN IF NOT EXISTS floor_area_sqft DECIMAL(10,2) UNSIGNED NULL;
CREATE TABLE IF NOT EXISTS payment_machine_mappings (
 location_id INT NOT NULL REFERENCES locations(id), source_key VARCHAR(48) CHARACTER SET ascii NOT NULL,
 machine_key VARCHAR(120) COLLATE utf8mb4_bin NOT NULL, asset_id INT NOT NULL REFERENCES assets(id),
 PRIMARY KEY(location_id,source_key,machine_key)
) DEFAULT CHARACTER SET utf8mb4;
CREATE TABLE IF NOT EXISTS payment_imports (
 id INT PRIMARY KEY AUTO_INCREMENT, location_id INT NOT NULL REFERENCES locations(id),
 imported_by INT NOT NULL REFERENCES users(id), source_key VARCHAR(48) CHARACTER SET ascii NOT NULL,
 connector VARCHAR(32) CHARACTER SET ascii NOT NULL, imported_at DATETIME NOT NULL,
 inserted_rows SMALLINT UNSIGNED NOT NULL, duplicate_rows SMALLINT UNSIGNED NOT NULL,
 INDEX(location_id,id)
);
CREATE TABLE IF NOT EXISTS payment_transactions (
 id BIGINT PRIMARY KEY AUTO_INCREMENT, location_id INT NOT NULL REFERENCES locations(id),
 import_id INT NOT NULL REFERENCES payment_imports(id), asset_id INT NULL REFERENCES assets(id),
 source_key VARCHAR(48) CHARACTER SET ascii NOT NULL, external_id VARCHAR(120) COLLATE utf8mb4_bin NOT NULL,
 source_machine_key VARCHAR(120) COLLATE utf8mb4_bin NOT NULL, activity_date DATE NOT NULL,
 amount_minor BIGINT NOT NULL, turns SMALLINT UNSIGNED NOT NULL,
 UNIQUE(location_id,source_key,external_id), INDEX(location_id,activity_date,asset_id)
) DEFAULT CHARACTER SET utf8mb4;
CREATE TABLE IF NOT EXISTS location_expenses (
 id INT PRIMARY KEY AUTO_INCREMENT, location_id INT NOT NULL REFERENCES locations(id),
 recorded_by INT NOT NULL REFERENCES users(id), expense_date DATE NOT NULL,
 category VARCHAR(32) NOT NULL, description VARCHAR(200) NOT NULL, amount_minor BIGINT UNSIGNED NOT NULL,
 voided_at DATETIME NULL, voided_by INT NULL REFERENCES users(id),
 INDEX(location_id,expense_date,voided_at,id)
);

CREATE TABLE IF NOT EXISTS financing_partners (
 id INT PRIMARY KEY AUTO_INCREMENT,
 seed_key VARCHAR(70) CHARACTER SET ascii NULL UNIQUE,
 name VARCHAR(160) NOT NULL UNIQUE,
 partner_type ENUM('manufacturer','reseller','lender','marketplace') NOT NULL,
 products VARCHAR(450) NOT NULL DEFAULT '',
 program_url VARCHAR(700) NULL,
 application_url VARCHAR(700) NULL,
 partner_url VARCHAR(700) NULL,
 api_docs_url VARCHAR(700) NULL,
 intake ENUM('unknown','distributor','hosted','referral','portal','api') NOT NULL DEFAULT 'unknown',
 api_status ENUM('unverified','advertised','documented','sandbox','production') NOT NULL DEFAULT 'unverified',
 relationship ENUM('research','contacted','onboarding','approved','inactive') NOT NULL DEFAULT 'research',
 compensation ENUM('unknown','referral','revenue_share','broker','none') NOT NULL DEFAULT 'unknown',
 compensation_status ENUM('unconfirmed','published','discussing','agreed') NOT NULL DEFAULT 'unconfirmed',
 verified_on DATE NULL,
 research_notes VARCHAR(1400) NOT NULL DEFAULT '',
 relationship_notes VARCHAR(1400) NOT NULL DEFAULT '',
 INDEX(relationship,partner_type,name)
);

CREATE TABLE IF NOT EXISTS equipment_loans (
 id INT PRIMARY KEY AUTO_INCREMENT, org_id INT NOT NULL REFERENCES organizations(id),
 location_id INT NOT NULL REFERENCES locations(id), lender_id INT NOT NULL REFERENCES financing_partners(id),
 created_by INT NOT NULL REFERENCES users(id),
 title VARCHAR(160) NOT NULL, currency CHAR(3) NOT NULL, scenario JSON NOT NULL,
 stage ENUM('draft','submitted','approved','ordered','delivered','funded') NOT NULL DEFAULT 'draft',
 lender_reference VARCHAR(150) NULL, purchase_order VARCHAR(150) NULL, delivery_reference VARCHAR(150) NULL,
 funding_reference VARCHAR(150) NULL,
 supplier_quote_id INT NULL REFERENCES supplier_quote_requests(id),
 UNIQUE(supplier_quote_id), INDEX(org_id,id), INDEX(stage,id),
 created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS equipment_loan_events (
 id INT PRIMARY KEY AUTO_INCREMENT, loan_id INT NOT NULL REFERENCES equipment_loans(id),
 actor_id INT NOT NULL REFERENCES users(id),
 stage ENUM('draft','submitted','approved','ordered','delivered','funded') NOT NULL,
 reference VARCHAR(150) NULL, note VARCHAR(1000) NOT NULL,
 occurred_at DATETIME NOT NULL, INDEX(loan_id,id)
);
CREATE TABLE IF NOT EXISTS equipment_loan_fees (
 id INT PRIMARY KEY AUTO_INCREMENT, loan_id INT NOT NULL REFERENCES equipment_loans(id),
 recorded_by INT NOT NULL REFERENCES users(id), kind ENUM('referral','origination') NOT NULL,
 payer ENUM('lender','borrower','supplier','other') NOT NULL, amount_minor BIGINT UNSIGNED NOT NULL,
 status ENUM('proposed','agreed','paid','void') NOT NULL DEFAULT 'proposed',
 reference VARCHAR(150) NULL, recorded_at DATETIME NOT NULL, INDEX(loan_id,id)
);

ALTER TABLE locations ADD COLUMN IF NOT EXISTS services_code CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL UNIQUE;
CREATE TABLE IF NOT EXISTS service_cleaners (
 id INT PRIMARY KEY AUTO_INCREMENT, location_id INT NOT NULL REFERENCES locations(id),
 name VARCHAR(150) NOT NULL, contact VARCHAR(254) NOT NULL DEFAULT '', active BOOLEAN NOT NULL DEFAULT TRUE,
 UNIQUE(location_id,name)
);
CREATE TABLE IF NOT EXISTS service_templates (
 id INT PRIMARY KEY AUTO_INCREMENT, location_id INT NOT NULL REFERENCES locations(id),
 cleaner_id INT NULL REFERENCES service_cleaners(id), kind ENUM('wash_fold','dry_cleaning') NOT NULL,
 name VARCHAR(140) NOT NULL, currency CHAR(3) NOT NULL, unit_minor INT UNSIGNED NOT NULL,
 minimum_minor INT UNSIGNED NOT NULL, pickup_minor INT UNSIGNED NOT NULL DEFAULT 0,
 delivery_minor INT UNSIGNED NOT NULL DEFAULT 0, commission_bps SMALLINT UNSIGNED NOT NULL DEFAULT 0,
 active BOOLEAN NOT NULL DEFAULT TRUE, UNIQUE(location_id,name), CHECK(commission_bps<=10000)
);
CREATE TABLE IF NOT EXISTS service_orders (
 id INT PRIMARY KEY AUTO_INCREMENT, location_id INT NOT NULL REFERENCES locations(id),
 template_id INT NOT NULL REFERENCES service_templates(id), cleaner_id INT NULL REFERENCES service_cleaners(id),
 submission_code CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 tracking_code CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
 pricing JSON NOT NULL, status ENUM('received','accepted','in_progress','ready','completed','canceled') NOT NULL DEFAULT 'received',
 customer VARCHAR(150) NOT NULL, customer_email VARCHAR(254) NOT NULL, phone VARCHAR(40) NOT NULL,
 fulfillment ENUM('dropoff','pickup','delivery','both') NOT NULL,
 address VARCHAR(300) NOT NULL, requested_pickup DATE NULL, requested_delivery DATE NULL,
 requested_items SMALLINT UNSIGNED NULL, units_hundredths INT UNSIGNED NULL, total_minor BIGINT UNSIGNED NULL,
 commission_minor BIGINT UNSIGNED NULL, notes VARCHAR(1000) NOT NULL, tags VARCHAR(400) NOT NULL DEFAULT '',
 cleaner_sent_at DATETIME NULL, cleaner_returned_at DATETIME NULL, cleaner_reference VARCHAR(150) NULL,
 created_at DATETIME NOT NULL, UNIQUE(location_id,submission_code), INDEX(location_id,id)
);
CREATE TABLE IF NOT EXISTS service_order_events (
 id INT PRIMARY KEY AUTO_INCREMENT, order_id INT NOT NULL REFERENCES service_orders(id),
 actor_id INT NULL REFERENCES users(id), event_type VARCHAR(32) CHARACTER SET ascii NOT NULL,
 note VARCHAR(500) NOT NULL DEFAULT '', occurred_at DATETIME NOT NULL, INDEX(order_id,id)
);
CREATE TABLE IF NOT EXISTS service_notification_jobs (
 event_id INT PRIMARY KEY REFERENCES service_order_events(id), order_id INT NOT NULL REFERENCES service_orders(id),
 next_attempt_at DATETIME NOT NULL, lease CHAR(64) NULL, lease_until DATETIME NULL,
 attempts SMALLINT UNSIGNED NOT NULL DEFAULT 0, sent_at DATETIME NULL, INDEX(sent_at,next_attempt_at)
);
CREATE TABLE IF NOT EXISTS service_routes (
 id INT PRIMARY KEY AUTO_INCREMENT, location_id INT NOT NULL REFERENCES locations(id),
 route_on DATE NOT NULL, label VARCHAR(150) NOT NULL, driver_id INT NULL REFERENCES users(id),
 window_start TIME NOT NULL, window_end TIME NOT NULL, INDEX(location_id,route_on,id)
);
CREATE TABLE IF NOT EXISTS service_route_stops (
 id INT PRIMARY KEY AUTO_INCREMENT, route_id INT NOT NULL REFERENCES service_routes(id),
 order_id INT NOT NULL REFERENCES service_orders(id), kind ENUM('pickup','delivery') NOT NULL,
 position SMALLINT UNSIGNED NOT NULL, completed_at DATETIME NULL, UNIQUE(order_id,kind), UNIQUE(route_id,position)
);

ALTER TABLE dropship_products MODIFY category ENUM('drum','motor','heating_element','blower_assembly','supply','replacement_part') NOT NULL;
CREATE TABLE IF NOT EXISTS group_purchase_campaigns (
 id INT PRIMARY KEY AUTO_INCREMENT, offer_id INT NOT NULL REFERENCES supplier_offers(id),
 title VARCHAR(160) NOT NULL, minimum_units INT UNSIGNED NOT NULL, closes_on DATE NOT NULL,
 target_unit_price DECIMAL(13,2) UNSIGNED NULL, confirmed_unit_price DECIMAL(13,2) UNSIGNED NULL,
 supplier_reference VARCHAR(150) NULL, status ENUM('open','released','canceled') NOT NULL DEFAULT 'open',
 created_by INT NOT NULL REFERENCES users(id), released_at DATETIME NULL, INDEX(status,closes_on,id)
);
CREATE TABLE IF NOT EXISTS group_purchase_pledges (
 campaign_id INT NOT NULL REFERENCES group_purchase_campaigns(id), location_id INT NOT NULL REFERENCES locations(id),
 org_id INT NOT NULL REFERENCES organizations(id), user_id INT NOT NULL REFERENCES users(id),
 quantity SMALLINT UNSIGNED NOT NULL, postal_code CHAR(5) NOT NULL, service ENUM('parcel','pallet') NOT NULL,
 accessorials CHAR(3) NOT NULL, model_id INT NULL REFERENCES models(id), serial_number VARCHAR(64) NULL,
 quote_id INT NULL UNIQUE REFERENCES supplier_quote_requests(id),
 PRIMARY KEY(campaign_id,location_id), INDEX(org_id,campaign_id)
);

CREATE TABLE IF NOT EXISTS location_documents (
 id INT PRIMARY KEY AUTO_INCREMENT, location_id INT NOT NULL REFERENCES locations(id),
 uploaded_by INT NOT NULL REFERENCES users(id), title VARCHAR(180) NOT NULL,
 category ENUM('lease','permit','inspection','warranty','insurance') NOT NULL,
 filename VARCHAR(180) NOT NULL, content_type VARCHAR(20) NOT NULL, bytes INT UNSIGNED NOT NULL,
 encrypted_file MEDIUMBLOB NOT NULL, iv BINARY(12) NOT NULL, tag BINARY(16) NOT NULL,
 renewal_on DATE NULL, reminder_days SMALLINT UNSIGNED NOT NULL DEFAULT 30,
 uploaded_at DATETIME NOT NULL, archived_at DATETIME NULL,
 INDEX(location_id,archived_at,renewal_on), INDEX(archived_at,renewal_on)
);
CREATE TABLE IF NOT EXISTS location_document_reminders (
 document_id INT NOT NULL REFERENCES location_documents(id), renewal_on DATE NOT NULL,
 recipient_id INT NOT NULL REFERENCES users(id),
 next_attempt_at DATETIME NOT NULL, attempts INT UNSIGNED NOT NULL DEFAULT 0,
 lease CHAR(64) NULL, lease_until DATETIME NULL, sent_at DATETIME NULL,
 PRIMARY KEY(document_id,renewal_on,recipient_id), INDEX(sent_at,next_attempt_at)
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS display_name VARCHAR(150) NULL;
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS location_scope ENUM('all','selected') NULL;
ALTER TABLE workspace_invites ADD COLUMN IF NOT EXISTS invite_name VARCHAR(150) NULL,
 ADD COLUMN IF NOT EXISTS location_ids JSON NULL;
CREATE UNIQUE INDEX IF NOT EXISTS locations_id_org ON locations(id,org_id);
CREATE TABLE IF NOT EXISTS membership_locations (
 user_id INT NOT NULL, org_id INT NOT NULL, location_id INT NOT NULL,
 PRIMARY KEY(user_id,org_id,location_id), INDEX(location_id,org_id),
 FOREIGN KEY (user_id,org_id) REFERENCES memberships(user_id,org_id) ON DELETE CASCADE,
 FOREIGN KEY (location_id,org_id) REFERENCES locations(id,org_id) ON DELETE CASCADE
);
INSERT IGNORE INTO membership_locations(user_id,org_id,location_id)
 SELECT m.user_id,m.org_id,l.id FROM memberships m JOIN locations l ON l.org_id=m.org_id
 WHERE m.location_scope IS NULL AND m.role NOT IN ('owner','guest');
UPDATE memberships SET location_scope=IF(role='owner','all','selected') WHERE location_scope IS NULL;
ALTER TABLE memberships MODIFY location_scope ENUM('all','selected') NOT NULL DEFAULT 'selected';
UPDATE workspace_invites i SET location_ids=COALESCE((SELECT JSON_ARRAYAGG(l.id)
 FROM locations l WHERE l.org_id=i.org_id),JSON_ARRAY()) WHERE i.location_ids IS NULL;

ALTER TABLE users ADD COLUMN IF NOT EXISTS account_status ENUM('demo','inactive','active') NOT NULL DEFAULT 'active';
CREATE TABLE IF NOT EXISTS user_account_status_events (
 id INT PRIMARY KEY AUTO_INCREMENT, user_id INT NOT NULL REFERENCES users(id),
 changed_by INT NOT NULL REFERENCES users(id),
 previous_status ENUM('demo','inactive','active') NOT NULL, next_status ENUM('demo','inactive','active') NOT NULL,
 changed_at DATETIME NOT NULL, INDEX(user_id,id)
);

CREATE TABLE IF NOT EXISTS payment_providers (
 id INT PRIMARY KEY AUTO_INCREMENT, slug VARCHAR(100) NOT NULL UNIQUE, name VARCHAR(150) NOT NULL,
 corporate_info TEXT NOT NULL, website VARCHAR(700) NOT NULL, focus VARCHAR(180) NOT NULL,
 priority SMALLINT NOT NULL DEFAULT 100,
 stage ENUM('research','outreach','evaluating','qualified','hold','declined') NOT NULL DEFAULT 'research',
 notes TEXT NULL
);
CREATE TABLE IF NOT EXISTS payment_research_sources (
 id INT PRIMARY KEY AUTO_INCREMENT, provider_id INT NOT NULL,
 source_key VARCHAR(80) NOT NULL, title VARCHAR(200) NOT NULL, url VARCHAR(700) NOT NULL, observed_on DATE NOT NULL,
 UNIQUE(provider_id,source_key), UNIQUE(provider_id,id),
 FOREIGN KEY(provider_id) REFERENCES payment_providers(id)
);
CREATE TABLE IF NOT EXISTS payment_processing_plans (
 id INT PRIMARY KEY AUTO_INCREMENT, provider_id INT NOT NULL,
 name VARCHAR(180) NOT NULL, market CHAR(2) NOT NULL DEFAULT 'US', currency CHAR(3) NOT NULL DEFAULT 'USD',
 basis ENUM('public','quote','contract') NOT NULL,
 channel ENUM('online','attended','unattended') NOT NULL,
 card_class ENUM('credit','debit','commercial','international','mixed') NOT NULL,
 source_id INT NOT NULL,
 CHECK (basis='public' OR card_class<>'mixed'),
 UNIQUE(provider_id,name), UNIQUE(provider_id,id),
 FOREIGN KEY(provider_id,source_id) REFERENCES payment_research_sources(provider_id,id)
);
CREATE TABLE IF NOT EXISTS payment_fee_schedules (
 id INT PRIMARY KEY AUTO_INCREMENT, provider_id INT NOT NULL, plan_id INT NOT NULL, source_id INT NOT NULL,
 kind VARCHAR(40) NOT NULL, unit ENUM('usd','percent') NOT NULL, amount DECIMAL(14,4) NOT NULL,
 effective_from DATE NULL, effective_to DATE NULL, end_source_id INT NULL, recorded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK (amount>=0), CHECK (effective_to IS NULL OR effective_from IS NULL OR effective_to>=effective_from),
 FOREIGN KEY(provider_id,plan_id) REFERENCES payment_processing_plans(provider_id,id),
 FOREIGN KEY(provider_id,source_id) REFERENCES payment_research_sources(provider_id,id),
 FOREIGN KEY(provider_id,end_source_id) REFERENCES payment_research_sources(provider_id,id),
 INDEX(plan_id,kind,effective_from,effective_to)
);
CREATE TABLE IF NOT EXISTS payment_hardware (
 id INT PRIMARY KEY AUTO_INCREMENT, provider_id INT NOT NULL, source_id INT NOT NULL,
 name VARCHAR(180) NOT NULL, details TEXT NOT NULL, UNIQUE(provider_id,name), UNIQUE(provider_id,id),
 FOREIGN KEY(provider_id,source_id) REFERENCES payment_research_sources(provider_id,id)
);
CREATE TABLE IF NOT EXISTS payment_supported_interfaces (
 id INT PRIMARY KEY AUTO_INCREMENT, provider_id INT NOT NULL, hardware_id INT NOT NULL, source_id INT NOT NULL,
 protocol VARCHAR(50) NOT NULL, scope TEXT NOT NULL, UNIQUE(hardware_id,protocol),
 FOREIGN KEY(provider_id,hardware_id) REFERENCES payment_hardware(provider_id,id),
 FOREIGN KEY(provider_id,source_id) REFERENCES payment_research_sources(provider_id,id)
);
CREATE TABLE IF NOT EXISTS payment_partnership_programs (
 id INT PRIMARY KEY AUTO_INCREMENT, provider_id INT NOT NULL, source_id INT NOT NULL,
 program_type VARCHAR(50) NOT NULL, details TEXT NOT NULL, UNIQUE(provider_id,program_type),
 FOREIGN KEY(provider_id,source_id) REFERENCES payment_research_sources(provider_id,id)
);
CREATE TABLE IF NOT EXISTS payment_contacts (
 id INT PRIMARY KEY AUTO_INCREMENT, provider_id INT NOT NULL, source_id INT NOT NULL, role VARCHAR(100) NOT NULL,
 email VARCHAR(254) NULL, phone VARCHAR(60) NULL, contact_url VARCHAR(700) NULL,
 UNIQUE(provider_id,role), FOREIGN KEY(provider_id,source_id) REFERENCES payment_research_sources(provider_id,id)
);
CREATE TABLE IF NOT EXISTS payment_commercial_agreements (
 id INT PRIMARY KEY AUTO_INCREMENT, provider_id INT NOT NULL, plan_id INT NOT NULL, source_id INT NOT NULL,
 label VARCHAR(180) NOT NULL,
 status ENUM('proposed','executed') NOT NULL,
 payout_basis ENUM('volume_percent','monthly_flat','margin_percent') NOT NULL, payout_rate DECIMAL(14,4) NOT NULL,
 effective_from DATE NOT NULL, effective_to DATE NULL, end_source_id INT NULL, conditions TEXT NOT NULL,
 CHECK (payout_rate>=0), CHECK(effective_to IS NULL OR effective_to>=effective_from),
 FOREIGN KEY(provider_id,plan_id) REFERENCES payment_processing_plans(provider_id,id),
 FOREIGN KEY(provider_id,source_id) REFERENCES payment_research_sources(provider_id,id),
 FOREIGN KEY(provider_id,end_source_id) REFERENCES payment_research_sources(provider_id,id),
 INDEX(plan_id,effective_from,effective_to)
);
CREATE TABLE IF NOT EXISTS payment_provider_findings (
 provider_id INT NOT NULL, topic VARCHAR(50) NOT NULL, source_id INT NOT NULL,
 status ENUM('verified','partial','unavailable') NOT NULL, detail TEXT NOT NULL,
 PRIMARY KEY(provider_id,topic),
 FOREIGN KEY(provider_id,source_id) REFERENCES payment_research_sources(provider_id,id)
);
CREATE TABLE IF NOT EXISTS payment_research_queue (
 provider_id INT NOT NULL, topic VARCHAR(50) NOT NULL,
 status ENUM('open','drafted','awaiting','resolved','blocked') NOT NULL DEFAULT 'open',
 next_review DATE NULL, notes TEXT NULL, updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 PRIMARY KEY(provider_id,topic), FOREIGN KEY(provider_id) REFERENCES payment_providers(id)
);

CREATE TABLE IF NOT EXISTS payment_savings_leads (
 id INT PRIMARY KEY AUTO_INCREMENT, submission CHAR(64) NOT NULL UNIQUE, name VARCHAR(150) NOT NULL,
 business VARCHAR(180) NOT NULL, email VARCHAR(254) NOT NULL, phone VARCHAR(40) NULL,
 activity VARCHAR(30) NOT NULL, machines INT NOT NULL, locations INT NOT NULL, monthly_sales DECIMAL(14,2) NOT NULL,
 current_processor VARCHAR(150) NOT NULL, authorized_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 status ENUM('new','reviewing','contacted','closed') NOT NULL DEFAULT 'new',
 created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS payment_savings_statements (
 lead_id INT PRIMARY KEY, encrypted_file MEDIUMBLOB NOT NULL, iv BINARY(12) NOT NULL, tag BINARY(16) NOT NULL,
 received_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, expires_at DATETIME NOT NULL,
 FOREIGN KEY(lead_id) REFERENCES payment_savings_leads(id) ON DELETE CASCADE, INDEX(expires_at)
);

ALTER TABLE locations ADD UNIQUE INDEX IF NOT EXISTS merchant_location_scope(org_id,id);
ALTER TABLE assets ADD UNIQUE INDEX IF NOT EXISTS merchant_asset_scope(org_id,id);

CREATE TABLE IF NOT EXISTS merchant_payment_accounts (
 id CHAR(36) PRIMARY KEY, org_id INT NOT NULL,
 provider VARCHAR(40) NOT NULL, environment ENUM('sandbox','production') NOT NULL,
 status ENUM('pending','onboarding','ready','restricted') NOT NULL DEFAULT 'pending',
 settlement_model ENUM('direct') NOT NULL DEFAULT 'direct', created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(org_id,provider,environment), UNIQUE(org_id,id,environment),
 FOREIGN KEY(org_id) REFERENCES organizations(id)
);
CREATE TABLE IF NOT EXISTS merchant_payment_customers (
 id CHAR(36) PRIMARY KEY, org_id INT NOT NULL, environment ENUM('sandbox','production') NOT NULL,
 display_name VARCHAR(150) NOT NULL, email VARCHAR(254) NULL,
 UNIQUE(org_id,id,environment), UNIQUE(org_id,environment,email), FOREIGN KEY(org_id) REFERENCES organizations(id)
);
CREATE TABLE IF NOT EXISTS merchant_payment_points (
 id CHAR(36) PRIMARY KEY, org_id INT NOT NULL, location_id INT NOT NULL, merchant_id CHAR(36) NOT NULL,
 environment ENUM('sandbox','production') NOT NULL, asset_id INT NOT NULL, access_code CHAR(64) NOT NULL UNIQUE,
 amount_minor INT UNSIGNED NOT NULL, enabled BOOLEAN NOT NULL DEFAULT TRUE,
 UNIQUE(asset_id,environment), UNIQUE(org_id,id,merchant_id,environment), CHECK(amount_minor>0),
 FOREIGN KEY(org_id,merchant_id,environment) REFERENCES merchant_payment_accounts(org_id,id,environment),
 FOREIGN KEY(org_id,asset_id) REFERENCES assets(org_id,id), FOREIGN KEY(org_id,location_id) REFERENCES locations(org_id,id)
);
CREATE TABLE IF NOT EXISTS merchant_payment_orders (
 id CHAR(36) PRIMARY KEY, org_id INT NOT NULL, location_id INT NOT NULL, merchant_id CHAR(36) NOT NULL,
 environment ENUM('sandbox','production') NOT NULL, customer_id CHAR(36) NULL,
 machine_point_id CHAR(36) NULL, service_order_id INT NULL, public_code CHAR(64) NOT NULL UNIQUE,
 submission_key CHAR(64) NULL UNIQUE,
 label VARCHAR(150) NOT NULL, total_minor INT UNSIGNED NOT NULL, currency CHAR(3) NOT NULL DEFAULT 'USD',
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(org_id,id,environment), UNIQUE(org_id,id,merchant_id,environment), UNIQUE(service_order_id,environment), CHECK(total_minor>0),
 FOREIGN KEY(org_id,merchant_id,environment) REFERENCES merchant_payment_accounts(org_id,id,environment),
 FOREIGN KEY(org_id,customer_id,environment) REFERENCES merchant_payment_customers(org_id,id,environment),
 FOREIGN KEY(org_id,machine_point_id,merchant_id,environment) REFERENCES merchant_payment_points(org_id,id,merchant_id,environment),
 FOREIGN KEY(service_order_id) REFERENCES service_orders(id), FOREIGN KEY(org_id,location_id) REFERENCES locations(org_id,id)
);
CREATE TABLE IF NOT EXISTS merchant_payment_invoices (
 id CHAR(36) PRIMARY KEY, org_id INT NOT NULL, environment ENUM('sandbox','production') NOT NULL,
 order_id CHAR(36) NOT NULL UNIQUE, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(org_id,order_id,environment) REFERENCES merchant_payment_orders(org_id,id,environment)
);
CREATE TABLE IF NOT EXISTS merchant_payment_transactions (
 id CHAR(36) PRIMARY KEY, org_id INT NOT NULL, order_id CHAR(36) NOT NULL, merchant_id CHAR(36) NOT NULL,
 environment ENUM('sandbox','production') NOT NULL, submission CHAR(64) NOT NULL,
 amount_minor INT UNSIGNED NOT NULL, captured_minor INT UNSIGNED NOT NULL DEFAULT 0,
 refunded_minor INT UNSIGNED NOT NULL DEFAULT 0, fee_minor INT NULL,
 status ENUM('reserved','checkout','processing','captured','expired','canceled','exception') NOT NULL DEFAULT 'reserved',
 checkout_url VARCHAR(700) NULL, last_exception VARCHAR(200) NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(order_id,submission), UNIQUE(org_id,id,environment), INDEX(merchant_id,environment),
 CHECK(amount_minor>0), CHECK(captured_minor<=amount_minor), CHECK(refunded_minor<=captured_minor),
 FOREIGN KEY(org_id,order_id,merchant_id,environment) REFERENCES merchant_payment_orders(org_id,id,merchant_id,environment),
 FOREIGN KEY(org_id,merchant_id,environment) REFERENCES merchant_payment_accounts(org_id,id,environment)
);
CREATE TABLE IF NOT EXISTS merchant_payment_external_refs (
 id BIGINT PRIMARY KEY AUTO_INCREMENT, org_id INT NOT NULL, merchant_id CHAR(36) NOT NULL,
 environment ENUM('sandbox','production') NOT NULL,
 entity_kind ENUM('organization','location','customer','order','invoice','payment','refund','dispute','settlement','settlement_entry','terminal') NOT NULL,
 entity_id VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 external_kind VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 external_id VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 account_binding VARCHAR(160) CHARACTER SET ascii COLLATE ascii_bin NULL UNIQUE,
 CHECK ((external_kind='account' AND account_binding IS NOT NULL) OR (external_kind<>'account' AND account_binding IS NULL)),
 UNIQUE(merchant_id,environment,external_kind,external_id),
 UNIQUE(merchant_id,environment,entity_kind,entity_id,external_kind),
 FOREIGN KEY(org_id,merchant_id,environment) REFERENCES merchant_payment_accounts(org_id,id,environment)
);
CREATE TABLE IF NOT EXISTS merchant_payment_refunds (
 id CHAR(36) PRIMARY KEY, org_id INT NOT NULL, payment_id CHAR(36) NOT NULL,
 environment ENUM('sandbox','production') NOT NULL, submission CHAR(64) NOT NULL,
 amount_minor INT UNSIGNED NOT NULL, status ENUM('requested','pending','succeeded','failed','canceled') NOT NULL DEFAULT 'requested',
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(payment_id,submission),
 FOREIGN KEY(org_id,payment_id,environment) REFERENCES merchant_payment_transactions(org_id,id,environment)
);
CREATE TABLE IF NOT EXISTS merchant_payment_disputes (
 id CHAR(36) PRIMARY KEY, org_id INT NOT NULL, payment_id CHAR(36) NOT NULL,
 environment ENUM('sandbox','production') NOT NULL, amount_minor INT UNSIGNED NOT NULL,
 status VARCHAR(40) NOT NULL, updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 FOREIGN KEY(org_id,payment_id,environment) REFERENCES merchant_payment_transactions(org_id,id,environment)
);
CREATE TABLE IF NOT EXISTS merchant_payment_settlements (
 id CHAR(36) PRIMARY KEY, org_id INT NOT NULL, merchant_id CHAR(36) NOT NULL,
 environment ENUM('sandbox','production') NOT NULL, amount_minor BIGINT NOT NULL,
 currency CHAR(3) NOT NULL, status VARCHAR(40) NOT NULL, arrival_at DATETIME NULL,
 reconciliation ENUM('unavailable','waiting','matched','exception') NOT NULL DEFAULT 'unavailable',
 reconciled_net_minor BIGINT NULL, UNIQUE(org_id,id,environment),
 FOREIGN KEY(org_id,merchant_id,environment) REFERENCES merchant_payment_accounts(org_id,id,environment)
);
CREATE TABLE IF NOT EXISTS merchant_payment_settlement_entries (
 id CHAR(36) PRIMARY KEY, org_id INT NOT NULL, settlement_id CHAR(36) NOT NULL,
 environment ENUM('sandbox','production') NOT NULL, source_reference VARCHAR(100) NULL,
 currency CHAR(3) NOT NULL, gross_minor BIGINT NOT NULL, fee_minor BIGINT NOT NULL, net_minor BIGINT NOT NULL,
 FOREIGN KEY(org_id,settlement_id,environment) REFERENCES merchant_payment_settlements(org_id,id,environment),
 INDEX(settlement_id), INDEX(source_reference)
);
CREATE TABLE IF NOT EXISTS merchant_payment_jobs (
 id BIGINT PRIMARY KEY AUTO_INCREMENT, org_id INT NOT NULL, merchant_id CHAR(36) NOT NULL,
 environment ENUM('sandbox','production') NOT NULL,
 kind ENUM('onboard','checkout','refund','webhook','reconcile') NOT NULL,
 dedupe_key VARCHAR(150) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 target_id VARCHAR(100) NOT NULL, event_type VARCHAR(80) NULL,
 status ENUM('pending','running','done','exception') NOT NULL DEFAULT 'pending',
 attempts SMALLINT UNSIGNED NOT NULL DEFAULT 0, lease CHAR(64) NULL, lease_until DATETIME NULL,
 next_attempt_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 last_error VARCHAR(200) NULL, UNIQUE(merchant_id,environment,kind,dedupe_key),
 INDEX(environment,status,next_attempt_at,id),
 FOREIGN KEY(org_id,merchant_id,environment) REFERENCES merchant_payment_accounts(org_id,id,environment)
);
CREATE TABLE IF NOT EXISTS merchant_payment_audit (
 id BIGINT PRIMARY KEY AUTO_INCREMENT, org_id INT NOT NULL, merchant_id CHAR(36) NOT NULL,
 environment ENUM('sandbox','production') NOT NULL, event_key VARCHAR(180) NOT NULL,
 entity_kind VARCHAR(24) NOT NULL, entity_id VARCHAR(100) NOT NULL, action VARCHAR(48) NOT NULL,
 actor_id INT NULL, detail JSON NOT NULL, occurred_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(merchant_id,environment,event_key), INDEX(org_id,environment,occurred_at),
 FOREIGN KEY(org_id,merchant_id,environment) REFERENCES merchant_payment_accounts(org_id,id,environment)
);
CREATE TRIGGER IF NOT EXISTS merchant_payment_audit_no_update
 BEFORE UPDATE ON merchant_payment_audit FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Payment audit history is append only';
CREATE TRIGGER IF NOT EXISTS merchant_payment_audit_no_delete
 BEFORE DELETE ON merchant_payment_audit FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Payment audit history is append only';

ALTER TABLE service_orders ADD COLUMN IF NOT EXISTS marketplace_managed BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS laundry_market_profiles (
 id INT PRIMARY KEY AUTO_INCREMENT, org_id INT NOT NULL, location_id INT NOT NULL UNIQUE,
 slug VARCHAR(120) NOT NULL UNIQUE, name VARCHAR(150) NOT NULL, description TEXT NOT NULL,
 coverage VARCHAR(500) NOT NULL, equipment VARCHAR(500) NOT NULL, service_types VARCHAR(500) NOT NULL,
 capacity_lb INT UNSIGNED NOT NULL, available_lb INT UNSIGNED NOT NULL, turnaround_hours SMALLINT UNSIGNED NOT NULL,
 certifications VARCHAR(500) NOT NULL, quality_standard VARCHAR(800) NOT NULL,
 insurance_reference VARCHAR(180) NOT NULL, insurance_until DATE NOT NULL,
 insurance_verified BOOLEAN NOT NULL DEFAULT FALSE, insurance_reviewed_by INT NULL, insurance_reviewed_at DATETIME NULL,
 contracts BOOLEAN NOT NULL DEFAULT FALSE,
 published BOOLEAN NOT NULL DEFAULT FALSE, UNIQUE(org_id,id),
 CHECK(available_lb<=capacity_lb), FOREIGN KEY(org_id,location_id) REFERENCES locations(org_id,id),
 FOREIGN KEY(insurance_reviewed_by) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS laundry_market_requests (
 id INT PRIMARY KEY AUTO_INCREMENT, profile_id INT NOT NULL, template_id INT NOT NULL,
 buyer_org_id INT NULL, buyer_user_id INT NULL, source ENUM('public','mcp','outsourcing') NOT NULL,
 access_code CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE, submission_key CHAR(64) NOT NULL UNIQUE,
 customer VARCHAR(150) NOT NULL, email VARCHAR(254) NOT NULL, phone VARCHAR(40) NOT NULL,
 business VARCHAR(150) NOT NULL, segment VARCHAR(32) NOT NULL, address VARCHAR(300) NOT NULL,
 units INT UNSIGNED NOT NULL, fulfillment ENUM('dropoff','pickup','delivery','both') NOT NULL,
 pickup_date DATE NULL, delivery_date DATE NULL, notes VARCHAR(1000) NOT NULL, delivery_consent BOOLEAN NOT NULL,
 status ENUM('requested','quoted','accepted','declined') NOT NULL DEFAULT 'requested', created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(profile_id) REFERENCES laundry_market_profiles(id), FOREIGN KEY(template_id) REFERENCES service_templates(id),
 FOREIGN KEY(buyer_org_id) REFERENCES organizations(id), FOREIGN KEY(buyer_user_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS laundry_market_quotes (
 id INT PRIMARY KEY AUTO_INCREMENT, request_id INT NOT NULL UNIQUE, pricing JSON NOT NULL, expires_on DATE NOT NULL,
 turnaround_hours SMALLINT UNSIGNED NOT NULL, terms VARCHAR(800) NOT NULL, created_by INT NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(request_id) REFERENCES laundry_market_requests(id), FOREIGN KEY(created_by) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS laundry_market_contracts (
 id INT PRIMARY KEY AUTO_INCREMENT, request_id INT NOT NULL UNIQUE, frequency_days SMALLINT UNSIGNED NOT NULL,
 next_run DATE NOT NULL, end_on DATE NOT NULL, status ENUM('offered','active','ended') NOT NULL DEFAULT 'offered',
 terms VARCHAR(800) NOT NULL, consent_at DATETIME NULL, FOREIGN KEY(request_id) REFERENCES laundry_market_requests(id)
);
CREATE TABLE IF NOT EXISTS laundry_market_orders (
 id INT PRIMARY KEY AUTO_INCREMENT, profile_id INT NOT NULL, request_id INT NOT NULL, service_order_id INT NOT NULL UNIQUE,
 occurrence DATE NOT NULL, public_code CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
 stage ENUM('booked','processing','inspection','rework','packaged','delivered','closed') NOT NULL DEFAULT 'booked',
 verified_units INT UNSIGNED NULL, estimated_weight BOOLEAN NOT NULL DEFAULT TRUE,
 quality_result VARCHAR(600) NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(request_id,occurrence), FOREIGN KEY(profile_id) REFERENCES laundry_market_profiles(id),
 FOREIGN KEY(request_id) REFERENCES laundry_market_requests(id), FOREIGN KEY(service_order_id) REFERENCES service_orders(id)
);
CREATE TABLE IF NOT EXISTS laundry_market_bags (
 id INT PRIMARY KEY AUTO_INCREMENT, order_id INT NOT NULL, code CHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
 state ENUM('tagged','collected','received','processing','packed','outbound','delivered') NOT NULL DEFAULT 'tagged',
 FOREIGN KEY(order_id) REFERENCES laundry_market_orders(id)
);
CREATE TABLE IF NOT EXISTS laundry_market_shipments (
 id INT PRIMARY KEY AUTO_INCREMENT, order_id INT NOT NULL, leg ENUM('pickup','delivery') NOT NULL,
 provider VARCHAR(40) NOT NULL, assigned_user_id INT NULL,
 courier_name VARCHAR(150) NULL, insurance_reference VARCHAR(180) NULL, insurance_until DATE NULL,
 collection_window DATETIME NOT NULL, delivery_window DATETIME NOT NULL,
 expense_minor INT UNSIGNED NOT NULL, currency CHAR(3) NOT NULL DEFAULT 'USD',
 state ENUM('scheduled','collected','completed','canceled') NOT NULL DEFAULT 'scheduled',
 provider_reference VARCHAR(110) NULL, proof_reference VARCHAR(500) NULL,
 UNIQUE(order_id,leg), FOREIGN KEY(order_id) REFERENCES laundry_market_orders(id), FOREIGN KEY(assigned_user_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS laundry_market_events (
 id BIGINT PRIMARY KEY AUTO_INCREMENT, order_id INT NOT NULL, bag_id INT NULL, shipment_id INT NULL,
 actor_id INT NULL, action VARCHAR(45) NOT NULL, note VARCHAR(800) NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(order_id) REFERENCES laundry_market_orders(id), FOREIGN KEY(bag_id) REFERENCES laundry_market_bags(id),
 FOREIGN KEY(shipment_id) REFERENCES laundry_market_shipments(id), FOREIGN KEY(actor_id) REFERENCES users(id)
);
CREATE TRIGGER IF NOT EXISTS laundry_market_events_no_update
 BEFORE UPDATE ON laundry_market_events FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Chain of custody is append only';
CREATE TRIGGER IF NOT EXISTS laundry_market_events_no_delete
 BEFORE DELETE ON laundry_market_events FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Chain of custody is append only';
CREATE TABLE IF NOT EXISTS laundry_market_complaints (
 id INT PRIMARY KEY AUTO_INCREMENT, order_id INT NOT NULL, details VARCHAR(800) NOT NULL,
 status ENUM('open','investigating','rework','refund_requested','resolved') NOT NULL DEFAULT 'open',
 resolution VARCHAR(800) NULL, refund_minor INT UNSIGNED NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(order_id) REFERENCES laundry_market_orders(id)
);
CREATE TABLE IF NOT EXISTS laundry_market_reviews (
 order_id INT PRIMARY KEY, score TINYINT UNSIGNED NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK(score BETWEEN 1 AND 5), FOREIGN KEY(order_id) REFERENCES laundry_market_orders(id)
);
CREATE TABLE IF NOT EXISTS laundry_market_mcp_keys (
 token_hash CHAR(64) PRIMARY KEY, org_id INT NOT NULL, user_id INT NOT NULL, expires_at DATETIME NOT NULL,
 UNIQUE(org_id,user_id), FOREIGN KEY(user_id,org_id) REFERENCES memberships(user_id,org_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS accounting_workspaces (
 org_id INT PRIMARY KEY, mode ENUM('csv','native','managed') NOT NULL DEFAULT 'csv',
 managed_from DATE NULL, mapping_revision INT UNSIGNED NOT NULL DEFAULT 1,
 approved_revision INT UNSIGNED NULL, approved_by INT NULL, approved_at DATETIME NULL,
 FOREIGN KEY(org_id) REFERENCES organizations(id), FOREIGN KEY(approved_by) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS accounting_qbo_connections (
 org_id INT PRIMARY KEY, realm_id VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
 environment ENUM('sandbox') NOT NULL DEFAULT 'sandbox', company VARCHAR(180) NOT NULL,
 token_cipher VARBINARY(16000) NULL, token_iv BINARY(12) NULL, token_tag BINARY(16) NULL,
 expires_at DATETIME NULL, status ENUM('connected','disconnected','reauthorize') NOT NULL DEFAULT 'connected',
 FOREIGN KEY(org_id) REFERENCES organizations(id)
);
CREATE TABLE IF NOT EXISTS accounting_oauth_states (
 state_hash CHAR(64) PRIMARY KEY, org_id INT NOT NULL, actor_id INT NOT NULL,
 session_hash CHAR(64) NOT NULL, expires_at DATETIME NOT NULL, FOREIGN KEY(org_id) REFERENCES organizations(id),
 FOREIGN KEY(actor_id) REFERENCES users(id), INDEX(expires_at)
);
CREATE TABLE IF NOT EXISTS accounting_account_mappings (
 org_id INT NOT NULL, code VARCHAR(50) NOT NULL, account_id VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NULL,
 item_id VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NULL,
 PRIMARY KEY(org_id,code), FOREIGN KEY(org_id) REFERENCES organizations(id)
);
CREATE TABLE IF NOT EXISTS accounting_external_refs (
 org_id INT NOT NULL, realm_id VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 kind VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 local_id VARCHAR(120) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 remote_type VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 remote_id VARCHAR(50) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 PRIMARY KEY(org_id,realm_id,kind,local_id), UNIQUE(org_id,realm_id,remote_type,remote_id),
 FOREIGN KEY(org_id) REFERENCES organizations(id)
);
CREATE TABLE IF NOT EXISTS accounting_documents (
 id CHAR(36) PRIMARY KEY, org_id INT NOT NULL,
 kind ENUM('invoice','sales_receipt','payment','credit_memo','refund','journal','deposit') NOT NULL,
 source_kind VARCHAR(30) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 source_id VARCHAR(115) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 invoice_id CHAR(36) NULL, customer_key VARCHAR(120) CHARACTER SET ascii COLLATE ascii_bin NULL,
 book_date DATE NOT NULL, total_minor BIGINT UNSIGNED NOT NULL, currency CHAR(3) NOT NULL DEFAULT 'USD',
 snapshot JSON NOT NULL, created_by INT NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(org_id,source_kind,source_id), UNIQUE(org_id,id), INDEX(org_id,kind,book_date),
 FOREIGN KEY(org_id) REFERENCES organizations(id), FOREIGN KEY(org_id,invoice_id) REFERENCES accounting_documents(org_id,id),
 FOREIGN KEY(created_by) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS accounting_processor_links (
 org_id INT NOT NULL, reference_type ENUM('transaction','settlement') NOT NULL,
 processor VARCHAR(40) NOT NULL, merchant_id CHAR(36) NOT NULL,
 external_id VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, document_id CHAR(36) NOT NULL,
 PRIMARY KEY(org_id,reference_type,processor,merchant_id,external_id,document_id),
 FOREIGN KEY(org_id,document_id) REFERENCES accounting_documents(org_id,id)
);
CREATE TABLE IF NOT EXISTS accounting_reconciliations (
 id CHAR(36) PRIMARY KEY, org_id INT NOT NULL, settlement_id CHAR(36) NOT NULL,
 gross_minor BIGINT UNSIGNED NOT NULL, fee_minor BIGINT UNSIGNED NOT NULL, refund_minor BIGINT UNSIGNED NOT NULL,
 adjustment_minor BIGINT NOT NULL, processor_net_minor BIGINT NOT NULL, bank_net_minor BIGINT NOT NULL,
 bank_date DATE NOT NULL, bank_reference VARCHAR(150) NOT NULL, evidence VARCHAR(250) NOT NULL,
 status ENUM('matched','difference','unclassified') NOT NULL, created_by INT NOT NULL,
 UNIQUE(org_id,settlement_id), UNIQUE(org_id,bank_reference), FOREIGN KEY(org_id) REFERENCES organizations(id),
 FOREIGN KEY(created_by) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS accounting_jobs (
 id BIGINT PRIMARY KEY AUTO_INCREMENT, org_id INT NOT NULL, realm_id VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 document_id CHAR(36) NOT NULL, mapping_revision INT UNSIGNED NOT NULL,
 status ENUM('pending','running','done','exception') NOT NULL DEFAULT 'pending',
 attempts SMALLINT UNSIGNED NOT NULL DEFAULT 0, lease CHAR(64) NULL, lease_until DATETIME NULL,
 created_at DATETIME NOT NULL, next_attempt_at DATETIME NOT NULL, last_error VARCHAR(220) NULL,
 UNIQUE(org_id,realm_id,document_id), INDEX(status,next_attempt_at,id),
 FOREIGN KEY(org_id,document_id) REFERENCES accounting_documents(org_id,id)
);
CREATE TABLE IF NOT EXISTS accounting_audit (
 id BIGINT PRIMARY KEY AUTO_INCREMENT, org_id INT NOT NULL, actor_id INT NULL, action VARCHAR(40) NOT NULL,
 subject VARCHAR(120) NOT NULL, detail JSON NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(org_id) REFERENCES organizations(id), INDEX(org_id,id)
);
CREATE TRIGGER IF NOT EXISTS accounting_audit_no_update
 BEFORE UPDATE ON accounting_audit FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Accounting audit is append only';
CREATE TRIGGER IF NOT EXISTS accounting_audit_no_delete
 BEFORE DELETE ON accounting_audit FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Accounting audit is append only';

CREATE TABLE IF NOT EXISTS workspace_mcp_keys (
 token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY, org_id INT NOT NULL, user_id INT NOT NULL,
 scope ENUM('research','operations','finance') NOT NULL, expires_at DATETIME NOT NULL,
 UNIQUE(org_id,user_id,scope), FOREIGN KEY(user_id,org_id) REFERENCES memberships(user_id,org_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS customer_mcp_keys (
 token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
 resource_kind ENUM('quote','order','invoice') NOT NULL, resource_id VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 approved_minor BIGINT UNSIGNED NULL, expires_at DATETIME NOT NULL,
 UNIQUE(resource_kind,resource_id), INDEX(expires_at)
);

CREATE TABLE IF NOT EXISTS payment_acquisition_pipeline (
 provider_id INT PRIMARY KEY, campaign VARCHAR(65) NOT NULL, priority TINYINT UNSIGNED NOT NULL,
 state VARCHAR(40) NOT NULL DEFAULT 'discovered', route VARCHAR(700) NOT NULL,
 recipient VARCHAR(254) NULL, verified_on DATE NOT NULL, blocked_reason VARCHAR(500) NULL,
 suppress_followup BOOLEAN NOT NULL DEFAULT FALSE, updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 FOREIGN KEY(provider_id) REFERENCES payment_providers(id)
);
CREATE TABLE IF NOT EXISTS payment_provider_correspondence (
 id BIGINT PRIMARY KEY AUTO_INCREMENT, provider_id INT NOT NULL,
 direction ENUM('outbound','inbound','failure') NOT NULL,
 message_id VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
 in_reply_to VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NULL, contact VARCHAR(254) NOT NULL,
 subject VARCHAR(260) NOT NULL, transport_status VARCHAR(35) NOT NULL,
 secure_file VARCHAR(130) NULL, received_at DATETIME NOT NULL,
 FOREIGN KEY(provider_id) REFERENCES payment_providers(id), INDEX(provider_id,received_at)
);
CREATE TABLE IF NOT EXISTS payment_provider_documents (
 id BIGINT PRIMARY KEY AUTO_INCREMENT, provider_id INT NOT NULL, correspondence_id BIGINT NULL,
 source_id INT NULL, title VARCHAR(180) NOT NULL, kind VARCHAR(40) NOT NULL,
 sha256 CHAR(64) NULL, scan_status VARCHAR(30) NOT NULL, secure_file VARCHAR(130) NULL,
 observed_on DATE NOT NULL, effective_from DATE NULL, effective_to DATE NULL,
 UNIQUE(correspondence_id,sha256), FOREIGN KEY(provider_id) REFERENCES payment_providers(id),
 FOREIGN KEY(correspondence_id) REFERENCES payment_provider_correspondence(id),
 FOREIGN KEY(provider_id,source_id) REFERENCES payment_research_sources(provider_id,id)
);
CREATE TABLE IF NOT EXISTS payment_provider_requirements (
 id BIGINT PRIMARY KEY AUTO_INCREMENT, provider_id INT NOT NULL, correspondence_id BIGINT NULL,
 topic VARCHAR(60) NOT NULL, reason VARCHAR(600) NOT NULL,
 state ENUM('open','provided_securely','dismissed') NOT NULL DEFAULT 'open',
 UNIQUE(provider_id,correspondence_id,topic), FOREIGN KEY(provider_id) REFERENCES payment_providers(id),
 FOREIGN KEY(correspondence_id) REFERENCES payment_provider_correspondence(id)
);
CREATE TABLE IF NOT EXISTS payment_provider_followups (
 id BIGINT PRIMARY KEY AUTO_INCREMENT, provider_id INT NOT NULL, campaign VARCHAR(65) NOT NULL,
 milestone SMALLINT UNSIGNED NOT NULL, due_on DATE NOT NULL,
 state ENUM('queued','sending','sent','stopped','needs_review','failed') NOT NULL DEFAULT 'queued',
 draft TEXT NULL, message_id VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NULL,
 UNIQUE(provider_id,campaign,milestone), FOREIGN KEY(provider_id) REFERENCES payment_providers(id), INDEX(state,due_on)
);
CREATE TABLE IF NOT EXISTS payment_provider_notifications (
 id BIGINT PRIMARY KEY AUTO_INCREMENT, provider_id INT NOT NULL, correspondence_id BIGINT NOT NULL,
 event_type VARCHAR(65) NOT NULL, summary VARCHAR(700) NOT NULL, notified_at DATETIME NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(correspondence_id,event_type), FOREIGN KEY(provider_id) REFERENCES payment_providers(id),
 FOREIGN KEY(correspondence_id) REFERENCES payment_provider_correspondence(id)
);
CREATE TABLE IF NOT EXISTS payment_provider_review_items (
 id BIGINT PRIMARY KEY AUTO_INCREMENT, provider_id INT NOT NULL, correspondence_id BIGINT NOT NULL,
 kind VARCHAR(50) NOT NULL, excerpt VARCHAR(900) NOT NULL, status ENUM('needs_review','recorded','dismissed') NOT NULL DEFAULT 'needs_review',
 observed_on DATE NOT NULL, effective_from DATE NULL, UNIQUE(correspondence_id,kind),
 FOREIGN KEY(provider_id) REFERENCES payment_providers(id), FOREIGN KEY(correspondence_id) REFERENCES payment_provider_correspondence(id)
);
CREATE TABLE IF NOT EXISTS payment_partner_commissions (
 id BIGINT PRIMARY KEY AUTO_INCREMENT, provider_id INT NOT NULL, source_id INT NOT NULL, category VARCHAR(40) NOT NULL,
 unit ENUM('percent','usd') NOT NULL, amount DECIMAL(14,4) NOT NULL, terms VARCHAR(1000) NOT NULL,
 effective_from DATE NULL, effective_to DATE NULL, FOREIGN KEY(provider_id,source_id) REFERENCES payment_research_sources(provider_id,id)
);
CREATE TABLE IF NOT EXISTS payment_hardware_compatibility (
 id BIGINT PRIMARY KEY AUTO_INCREMENT, provider_id INT NOT NULL, hardware_id INT NOT NULL, source_id INT NOT NULL,
 equipment VARCHAR(180) NOT NULL, interface VARCHAR(60) NOT NULL, details VARCHAR(800) NOT NULL, effective_from DATE NULL,
 FOREIGN KEY(provider_id,hardware_id) REFERENCES payment_hardware(provider_id,id),
 FOREIGN KEY(provider_id,source_id) REFERENCES payment_research_sources(provider_id,id)
);
CREATE TABLE IF NOT EXISTS payment_api_capabilities (
 id BIGINT PRIMARY KEY AUTO_INCREMENT, provider_id INT NOT NULL, source_id INT NOT NULL,
 capability VARCHAR(70) NOT NULL, status ENUM('documented','sandbox','approved','unknown') NOT NULL,
 details VARCHAR(800) NOT NULL, effective_from DATE NULL, UNIQUE(provider_id,capability),
 FOREIGN KEY(provider_id,source_id) REFERENCES payment_research_sources(provider_id,id)
);
CREATE TABLE IF NOT EXISTS payment_acquisition_runs (
 id BIGINT PRIMARY KEY AUTO_INCREMENT, started_at DATETIME NOT NULL, completed_at DATETIME NULL,
 status ENUM('running','success','failed') NOT NULL, detail VARCHAR(250) NULL
);

CREATE TABLE IF NOT EXISTS user_social_identities (
 user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 provider ENUM('google','linkedin','apple') NOT NULL,
 client_id VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 subject_id VARBINARY(255) NOT NULL,
 provider_email VARCHAR(254),
 linked_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(user_id,provider), UNIQUE(provider,client_id,subject_id)
);
CREATE TABLE IF NOT EXISTS social_signin_states (
 state_hash CHAR(64) PRIMARY KEY, browser_hash CHAR(64) NOT NULL,
 provider ENUM('google','linkedin','apple') NOT NULL,
 nonce CHAR(64) NOT NULL, verifier CHAR(64) NOT NULL,
 callback_url VARCHAR(255) NOT NULL, next_path VARCHAR(200) NOT NULL,
 session_hash CHAR(64), expires_at DATETIME NOT NULL, INDEX(expires_at)
);
