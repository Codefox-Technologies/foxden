-- The rows 0104 left unchecked: reads and writes go on while this reads the table.
ALTER TABLE record_event_field VALIDATE CONSTRAINT record_event_field_attr_check;
