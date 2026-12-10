BEGIN;
CREATE TEMP TABLE seed_products (code text, name text, description text, unit_price numeric(12, 2), units integer) ON COMMIT DROP;
INSERT INTO seed_products VALUES
('DEMO-001','Kit de limpieza para pileta','Kit completo para mantener limpia la pileta.',18990,12),
('DEMO-002','Botella térmica 750 ml','Botella térmica reutilizable de acero inoxidable.',12490,20),
('DEMO-003','Lámpara LED portátil','Lámpara LED portátil para escritorio, camping o cortes de luz.',8990,15),
('DEMO-004','Organizador multiuso','Organizador modular para cocina, baño u oficina.',6490,18),
('DEMO-005','Auriculares inalámbricos','Auriculares Bluetooth compactos con estuche de carga.',15990,16),
('DEMO-006','Mochila urbana','Mochila resistente para uso diario y notebook.',28990,10),
('DEMO-007','Set de herramientas básico','Set de herramientas para reparaciones domésticas.',21990,8),
('DEMO-008','Sartén antiadherente 24 cm','Sartén antiadherente para cocina diaria.',13990,11),
('DEMO-009','Termo de acero 1 litro','Termo de acero inoxidable de un litro.',24990,9),
('DEMO-010','Planta artificial decorativa','Planta artificial para decorar interiores.',7990,14),
('DEMO-011','Cargador USB-C rápido','Cargador USB-C de carga rápida.',10990,22),
('DEMO-012','Toalla de microfibra','Toalla absorbente de microfibra multiuso.',3490,30),
('DEMO-013','Cuaderno universitario','Cuaderno universitario de tapa dura.',4290,25),
('DEMO-014','Parlante Bluetooth portátil','Parlante Bluetooth portátil con batería recargable.',19990,13);
INSERT INTO catalog.products (id,code,name,description,unit_price)
SELECT gen_random_uuid(),code,name,description,unit_price FROM seed_products ON CONFLICT (code) DO NOTHING;
INSERT INTO commerce.inventory (product_id,available_units)
SELECT p.id,s.units FROM seed_products s JOIN catalog.products p ON p.code=s.code
ON CONFLICT (product_id) DO NOTHING;
COMMIT;
