const express = require("express");
const pool = require("../db");
const authenticateToken = require("../middleware/auth");
const cache = require("../cache");
const { logActivity } = require("../middleware/activity");
const { getAllowedNextStatuses, isAllowedStatusTransition } = require("../statusTransitions");

const router = express.Router();

// Track parcel by tracking number
router.get("/:trackingNumber", authenticateToken, async (req, res) => {
    try {
        const { trackingNumber } = req.params;

        const result = await pool.query(
            `SELECT
                p.parcel_id,
                p.tracking_number,
                p.weight_kg,
                p.parcel_type,

                o.order_id,
                o.customer_id,
                o.total_cost,
                o.status AS order_status,
                o.order_date,

                c.first_name,
                c.last_name,

                h.status AS current_status,
                h.timestamp AS last_update,

                COALESCE(
                    dep.city,
                    (
                        SELECT dep2.city
                        FROM parcel_status_history prev
                        LEFT JOIN depots dep2 ON prev.depot_id = dep2.depot_id
                        WHERE prev.parcel_id = p.parcel_id
                          AND prev.depot_id IS NOT NULL
                        ORDER BY prev.timestamp DESC, prev.history_id DESC
                        LIMIT 1
                    )
                ) AS current_city

            FROM parcels p

            JOIN orders o ON p.order_id = o.order_id
            JOIN customers c ON o.customer_id = c.customer_id

            LEFT JOIN LATERAL (
                SELECT *
                FROM parcel_status_history
                WHERE parcel_id = p.parcel_id
                ORDER BY timestamp DESC, history_id DESC
                LIMIT 1
            ) h ON true

            LEFT JOIN depots dep ON h.depot_id = dep.depot_id

            WHERE p.tracking_number = $1`,
            [trackingNumber]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                message: "Parcel not found"
            });
        }

        const parcel = result.rows[0];

        // Customers can track only their own parcels
        if (
            req.user.role === "Customer" &&
            Number(req.user.customer_id) !== Number(parcel.customer_id)
        ) {
            return res.status(403).json({
                message: "Access denied"
            });
        }

        if (!["Customer", "Manager", "Admin"].includes(req.user.role)) {
            return res.status(403).json({
                message: "Access denied"
            });
        }

        // Get full status history
        const historyResult = await pool.query(
            `SELECT
                h.status,
                h.timestamp,
                dep.city AS city,
                dep.name AS depot_name
             FROM parcel_status_history h
             LEFT JOIN depots dep ON h.depot_id = dep.depot_id
             WHERE h.parcel_id = $1
             ORDER BY h.timestamp ASC, h.history_id ASC`,
            [parcel.parcel_id]
        );

        res.json({
            tracking_number: parcel.tracking_number,
            parcel: {
                parcel_id: parcel.parcel_id,
                weight_kg: parcel.weight_kg,
                parcel_type: parcel.parcel_type
            },
            order: {
                order_id: parcel.order_id,
                status: parcel.order_status,
                total_cost: parcel.total_cost,
                order_date: parcel.order_date
            },
            current_status: parcel.current_status,
            current_city: parcel.current_city,
            last_update: parcel.last_update,
            history: historyResult.rows
        });

    } catch (error) {
        console.error("Tracking error:", error);

        res.status(500).json({
            message: "Failed to track parcel"
        });
    }
});

// Update parcel status (Manager/Admin only)
router.patch("/:trackingNumber/status", authenticateToken, async (req, res) => {
    const allowedStatuses = [
        "Created",
        "In Transit",
        "At Depot",
        "Out for delivery",
        "Delivered",
        "Cancelled"
    ];

    const { status, depot_id } = req.body || {};
    const { trackingNumber } = req.params;

    if (!["Manager", "Admin"].includes(req.user.role)) {
        return res.status(403).json({
            message: "Only managers and admins can update parcel status"
        });
    }

    if (!allowedStatuses.includes(status)) {
        return res.status(400).json({
            message: "Invalid parcel status"
        });
    }

    if (
        depot_id !== undefined &&
        (!Number.isInteger(Number(depot_id)) || Number(depot_id) <= 0)
    ) {
        return res.status(400).json({
            message: "Invalid depot ID"
        });
    }

    let client;

    try {
        client = await pool.connect();
        await client.query("BEGIN");

        // Find and lock the parcel and its order
        const parcelResult = await client.query(
            `SELECT
                p.parcel_id,
                o.order_id
             FROM parcels p
             JOIN orders o ON p.order_id = o.order_id
             WHERE p.tracking_number = $1
             FOR UPDATE OF p, o`,
            [trackingNumber]
        );

        if (parcelResult.rows.length === 0) {
            await client.query("ROLLBACK");

            return res.status(404).json({
                message: "Parcel not found"
            });
        }

        const parcel = parcelResult.rows[0];

        // Delivered and Cancelled are terminal states. Do not allow a later
        // request to reopen or overwrite a completed/cancelled parcel.
        const latestStatusResult = await client.query(
            `SELECT status
             FROM parcel_status_history
             WHERE parcel_id = $1
             ORDER BY timestamp DESC, history_id DESC
             LIMIT 1`,
            [parcel.parcel_id]
        );
        const currentStatus = latestStatusResult.rows[0]?.status || "Created";
        const allowedNext = getAllowedNextStatuses(currentStatus);
        if (allowedNext.length === 0) {
            await client.query("ROLLBACK");
            return res.status(409).json({
                message: `Parcel is already in terminal or unsupported status: ${currentStatus}`
            });
        }
        if (!isAllowedStatusTransition(currentStatus, status)) {
            await client.query("ROLLBACK");
            return res.status(409).json({
                message: `Invalid status transition: ${currentStatus} → ${status}`,
                current_status: currentStatus,
                allowed_next_statuses: allowedNext
            });
        }

        // Validate depot if provided
        if (depot_id !== undefined) {
            const depotResult = await client.query(
                `SELECT depot_id
                 FROM depots
                 WHERE depot_id = $1`,
                [Number(depot_id)]
            );

            if (depotResult.rows.length === 0) {
                await client.query("ROLLBACK");

                return res.status(404).json({
                    message: "Depot not found"
                });
            }
        }

        // Add a new status history record
        const historyResult = await client.query(
            `INSERT INTO parcel_status_history (
                parcel_id,
                status,
                depot_id
             )
             VALUES ($1, $2, $3)
             RETURNING *`,
            [
                parcel.parcel_id,
                status,
                depot_id === undefined ? null : Number(depot_id)
            ]
        );

        // Update order status
        await client.query(
            `UPDATE orders
             SET status = $1
             WHERE order_id = $2`,
            [status, parcel.order_id]
        );

        await client.query("COMMIT");
        await cache.delPattern("orders:");
        await logActivity({
            userId: req.user.user_id,
            action: "PARCEL_STATUS_UPDATED",
            entityType: "parcel",
            entityId: parcel.parcel_id,
            details: { tracking_number: trackingNumber, status }
        });

        res.status(200).json({
            message: "Parcel status updated successfully",
            tracking_number: trackingNumber,
            order_id: parcel.order_id,
            status: status,
            history: historyResult.rows[0]
        });

    } catch (error) {
        if (client) {
            await client.query("ROLLBACK").catch(() => {});
        }

        console.error("Update status error:", error);

        res.status(500).json({
            message: "Failed to update parcel status"
        });

    } finally {
        if (client) {
            client.release();
        }
    }
});

module.exports = router;