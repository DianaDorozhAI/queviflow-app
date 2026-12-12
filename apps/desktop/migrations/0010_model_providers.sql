ALTER TABLE managed_agent ADD COLUMN provider VARCHAR(16) NOT NULL DEFAULT 'openai';

UPDATE managed_agent
SET provider = COALESCE(
    (SELECT provider FROM model_connection WHERE owner_id = managed_agent.owner_id),
    'openai'
);

CREATE TABLE model_connection_next (
    owner_id CHAR(32) NOT NULL,
    provider VARCHAR(16) NOT NULL,
    encrypted_key TEXT NOT NULL,
    default_model VARCHAR(120) NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL,
    PRIMARY KEY (owner_id, provider),
    FOREIGN KEY(owner_id) REFERENCES member (id) ON DELETE CASCADE
);

INSERT INTO model_connection_next (owner_id, provider, encrypted_key, default_model, created_at, updated_at)
SELECT owner_id, provider, encrypted_key, default_model, created_at, updated_at FROM model_connection;
DROP TABLE model_connection;
ALTER TABLE model_connection_next RENAME TO model_connection;
