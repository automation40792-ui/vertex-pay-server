// ═══════════════════════════════════════════════════════════════
// VERTEX PAY LICENSE ACTIVATION SERVER
// ═══════════════════════════════════════════════════════════════
// This server enforces ONE KEY = ONE PC policy
// 
// Setup Instructions:
// 1. Install Node.js
// 2. npm install express sqlite3 body-parser
// 3. Run: node server.js
// 4. Deploy to your server (Heroku, DigitalOcean, AWS, etc.)
// ═══════════════════════════════════════════════════════════════

const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const bodyParser = require('body-parser');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));

// Database setup
const db = new sqlite3.Database('./license_activation.db', (err) => {
    if (err) {
        console.error('Database error:', err.message);
    } else {
        console.log('✅ Connected to license database');
        initializeDatabase();
    }
});

// Initialize database tables
function initializeDatabase() {
    db.run(`
        CREATE TABLE IF NOT EXISTS license_activations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            license_key TEXT UNIQUE NOT NULL,
            hardware_id TEXT NOT NULL,
            product_code TEXT NOT NULL,
            activation_date DATETIME DEFAULT CURRENT_TIMESTAMP,
            last_verification_date DATETIME DEFAULT CURRENT_TIMESTAMP,
            activation_count INTEGER DEFAULT 1,
            is_active INTEGER DEFAULT 1
        )
    `, (err) => {
        if (err) {
            console.error('Table creation error:', err.message);
        } else {
            console.log('✅ Database tables ready');
        }
    });

    // Create index for faster lookups
    db.run(`CREATE INDEX IF NOT EXISTS idx_license_key ON license_activations(license_key)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_hardware_id ON license_activations(hardware_id)`);
}

// ═══════════════════════════════════════════════════════════════
// ACTIVATION ENDPOINT - The core enforcement logic
// ═══════════════════════════════════════════════════════════════
app.post('/api/license/activate', (req, res) => {
    const { licenseKey, hardwareId, productCode, timestamp } = req.body;

    // Validation
    if (!licenseKey || !hardwareId || !productCode) {
        return res.status(400).json({
            success: false,
            message: 'Missing required parameters: licenseKey, hardwareId, productCode'
        });
    }

    // Check if this key already exists in database
    db.get(
        'SELECT * FROM license_activations WHERE license_key = ?',
        [licenseKey],
        (err, row) => {
            if (err) {
                console.error('Database error:', err.message);
                return res.status(500).json({
                    success: false,
                    message: 'Server error during activation'
                });
            }

            if (row) {
                // KEY ALREADY ACTIVATED
                if (row.hardware_id === hardwareId) {
                    // Same PC - Allow (re-activation after reinstall)
                    updateLastVerification(licenseKey);
                    return res.json({
                        success: true,
                        message: 'License re-verified successfully',
                        boundHardwareId: row.hardware_id,
                        activationDate: row.activation_date
                    });
                } else {
                    // DIFFERENT PC - REJECT!
                    console.log(`❌ BLOCKED: Key ${licenseKey} attempted activation on different PC`);
                    console.log(`   Original PC: ${row.hardware_id.substring(0, 16)}...`);
                    console.log(`   Attempted PC: ${hardwareId.substring(0, 16)}...`);
                    
                    return res.status(403).json({
                        success: false,
                        message: 'This license key has already been activated on another computer. Each key can only be used on ONE PC.',
                        boundHardwareId: row.hardware_id.substring(0, 16) + '...' // Partial for security
                    });
                }
            } else {
                // NEW KEY - First activation
                db.run(
                    `INSERT INTO license_activations 
                     (license_key, hardware_id, product_code, activation_date) 
                     VALUES (?, ?, ?, CURRENT_TIMESTAMP)`,
                    [licenseKey, hardwareId, productCode],
                    function(err) {
                        if (err) {
                            console.error('Activation error:', err.message);
                            return res.status(500).json({
                                success: false,
                                message: 'Failed to activate license'
                            });
                        }

                        console.log(`✅ NEW ACTIVATION: ${licenseKey} → PC: ${hardwareId.substring(0, 16)}...`);
                        
                        return res.json({
                            success: true,
                            message: 'License activated successfully',
                            boundHardwareId: hardwareId,
                            activationDate: new Date().toISOString()
                        });
                    }
                );
            }
        }
    );
});

// Helper function to update last verification date
function updateLastVerification(licenseKey) {
    db.run(
        'UPDATE license_activations SET last_verification_date = CURRENT_TIMESTAMP WHERE license_key = ?',
        [licenseKey]
    );
}

// ═══════════════════════════════════════════════════════════════
// VERIFICATION ENDPOINT - Check if key is still valid
// ═══════════════════════════════════════════════════════════════
app.post('/api/license/verify', (req, res) => {
    const { licenseKey, hardwareId } = req.body;

    if (!licenseKey || !hardwareId) {
        return res.status(400).json({
            success: false,
            message: 'Missing parameters'
        });
    }

    db.get(
        'SELECT * FROM license_activations WHERE license_key = ? AND hardware_id = ?',
        [licenseKey, hardwareId],
        (err, row) => {
            if (err) {
                return res.status(500).json({ success: false, message: 'Server error' });
            }

            if (row) {
                updateLastVerification(licenseKey);
                return res.json({
                    success: true,
                    isValid: true,
                    activationDate: row.activation_date
                });
            } else {
                return res.json({
                    success: false,
                    isValid: false,
                    message: 'License not found or hardware mismatch'
                });
            }
        }
    );
});

// ═══════════════════════════════════════════════════════════════
// ADMIN ENDPOINTS - For managing licenses
// ═══════════════════════════════════════════════════════════════

// Get all activations (admin only - add authentication in production!)
app.get('/api/admin/activations', (req, res) => {
    db.all(
        'SELECT license_key, hardware_id, activation_date, last_verification_date FROM license_activations ORDER BY activation_date DESC',
        (err, rows) => {
            if (err) {
                return res.status(500).json({ error: err.message });
            }
            res.json({ activations: rows });
        }
    );
});

// Deactivate a license (admin only - add authentication in production!)
app.post('/api/admin/deactivate', (req, res) => {
    const { licenseKey } = req.body;

    db.run(
        'DELETE FROM license_activations WHERE license_key = ?',
        [licenseKey],
        function(err) {
            if (err) {
                return res.status(500).json({ success: false, message: err.message });
            }
            
            console.log(`🔓 DEACTIVATED: ${licenseKey}`);
            res.json({
                success: true,
                message: 'License deactivated successfully',
                rowsAffected: this.changes
            });
        }
    );
});

// Statistics endpoint
app.get('/api/stats', (req, res) => {
    db.get(
        'SELECT COUNT(*) as total_activations FROM license_activations',
        (err, row) => {
            if (err) {
                return res.status(500).json({ error: err.message });
            }
            res.json({
                totalActivations: row.total_activations,
                serverStatus: 'online'
            });
        }
    );
});

// Health check
app.get('/health', (req, res) => {
    res.json({ status: 'OK', timestamp: new Date().toISOString() });
});

// Start server
app.listen(PORT, () => {
    console.log('═══════════════════════════════════════════════════════════');
    console.log('   VERTEX PAY LICENSE ACTIVATION SERVER');
    console.log('═══════════════════════════════════════════════════════════');
    console.log(`✅ Server running on port ${PORT}`);
    console.log(`📡 Activation endpoint: http://localhost:${PORT}/api/license/activate`);
    console.log(`📊 Admin panel: http://localhost:${PORT}/api/admin/activations`);
    console.log('═══════════════════════════════════════════════════════════');
});

// Graceful shutdown
process.on('SIGINT', () => {
    db.close((err) => {
        if (err) {
            console.error(err.message);
        }
        console.log('\n👋 Server shut down');
        process.exit(0);
    });
});
