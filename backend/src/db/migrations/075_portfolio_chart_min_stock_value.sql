-- Portfolio sector bar charts - minimum stock value thresholds (2026-11-27). A stock whose position
-- value (quantity x current price) is below the threshold gets no bar in the Allocation / Performance
-- Top-6 and 7-12 sector charts. Sector header totals, KPI pills and the Holdings table still include it.
-- Two independent thresholds: one for a single (Legacy/Flex) portfolio, one for the merged All Portfolio
-- view (where the value is the merged position across portfolios). Default 0 = nothing hidden, so this
-- migration changes no behavior until an admin-master sets a value.
INSERT INTO m_config_group (name, description) VALUES
  ('Portfolio Chart Display', 'Display thresholds for the Portfolio page sector bar charts.');

INSERT INTO m_config_property (group_id, property_key, name, description, value_type, min_value, max_value, status)
SELECT id, 'portfolio_chart_min_stock_value_individual', 'Stock Value (Individual) - Min Threshold',
       'A stock worth less than this many dollars is not drawn in the Allocation / Performance sector bar charts of an individual (Legacy or Flex) portfolio. Totals still include it. 0 = show everything.',
       'integer', '0', '1000000', 'active'
FROM m_config_group WHERE name = 'Portfolio Chart Display';

INSERT INTO m_config_property (group_id, property_key, name, description, value_type, min_value, max_value, status)
SELECT id, 'portfolio_chart_min_stock_value_all', 'Stock Value (All) - Min Threshold',
       'A stock worth less than this many dollars (merged across portfolios) is not drawn in the Allocation / Performance sector bar charts of the All Portfolio view. Totals still include it. 0 = show everything.',
       'integer', '0', '1000000', 'active'
FROM m_config_group WHERE name = 'Portfolio Chart Display';

INSERT INTO m_config_property_value (property_id, value, version, is_active)
  SELECT id, '0', 1, true FROM m_config_property WHERE property_key = 'portfolio_chart_min_stock_value_individual';
INSERT INTO m_config_property_value (property_id, value, version, is_active)
  SELECT id, '0', 1, true FROM m_config_property WHERE property_key = 'portfolio_chart_min_stock_value_all';
