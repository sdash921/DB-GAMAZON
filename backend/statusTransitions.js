const ALLOWED_NEXT_STATUSES = Object.freeze({
  "Created": Object.freeze(["In Transit", "At Depot", "Cancelled"]),
  "In Transit": Object.freeze(["At Depot", "Out for delivery", "Cancelled"]),
  "At Depot": Object.freeze(["In Transit", "Out for delivery", "Cancelled"]),
  "Out for delivery": Object.freeze(["At Depot", "Delivered", "Cancelled"])
});

function getAllowedNextStatuses(currentStatus) {
  return ALLOWED_NEXT_STATUSES[currentStatus] || [];
}

function isAllowedStatusTransition(currentStatus, nextStatus) {
  return getAllowedNextStatuses(currentStatus).includes(nextStatus);
}

module.exports = { ALLOWED_NEXT_STATUSES, getAllowedNextStatuses, isAllowedStatusTransition };
