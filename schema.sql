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
ALTER TABLE memberships MODIFY role ENUM('owner','technician','engineer','catalog_manager','guest','staff','accountant','manager') NOT NULL;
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
 email VARCHAR(254) NOT NULL, role ENUM('guest','staff','accountant','manager','owner') NOT NULL,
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
