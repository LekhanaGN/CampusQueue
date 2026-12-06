(function () {
    let socket = null;
    let desiredServiceIds = [];
    let joinedServiceIds = new Set();
    let queueUpdateCallback = null;
    let personalUpdateCallback = null;
    let statusCallback = null;
    let lastStatus = "";

    function setStatus(status) {
        if (status === lastStatus) return;
        lastStatus = status;
        if (statusCallback) statusCallback(status);
    }

    function normalizeIds(serviceIds) {
        return Array.from(
            new Set(
                (serviceIds || [])
                    .map(Number)
                    .filter((id) => Number.isInteger(id) && id > 0)
            )
        );
    }

    function updateSubscriptions(serviceIds) {
        desiredServiceIds = normalizeIds(serviceIds);

        if (!socket || !socket.connected) {
            return;
        }

        const nextSet = new Set(desiredServiceIds);

        joinedServiceIds.forEach((serviceId) => {
            if (!nextSet.has(serviceId)) {
                socket.emit("queue:unsubscribe", { serviceId });
                joinedServiceIds.delete(serviceId);
            }
        });

        desiredServiceIds.forEach((serviceId) => {
            if (!joinedServiceIds.has(serviceId)) {
                socket.emit("queue:subscribe", { serviceId }, (ack) => {
                    if (ack && ack.ok) {
                        joinedServiceIds.add(serviceId);
                    }
                });
            }
        });
    }

    function connect(options) {
        if (!window.io) return;
        if (socket) socket.disconnect();

        queueUpdateCallback = options.onQueueUpdate || null;
        personalUpdateCallback = options.onPersonalUpdate || null;
        statusCallback = options.onStatusChange || null;
        desiredServiceIds = normalizeIds(options.serviceIds);
        joinedServiceIds = new Set();

        socket = window.io({
            auth: { token: options.token },
            transports: ["websocket", "polling"]
        });

        socket.on("connect", () => {
            joinedServiceIds = new Set();
            setStatus("live");
            updateSubscriptions(desiredServiceIds);
        });

        socket.on("disconnect", () => {
            joinedServiceIds = new Set();
            setStatus("offline");
        });

        socket.on("reconnect_attempt", () => {
            setStatus("reconnecting");
        });

        socket.on("connect_error", () => {
            joinedServiceIds = new Set();
            setStatus("offline");
        });

        socket.io.on("reconnect_attempt", () => {
            setStatus("reconnecting");
        });

        socket.on("queue:updated", (payload) => {
            if (queueUpdateCallback) queueUpdateCallback(payload);
        });

        socket.on("queue:personal-updated", (payload) => {
            if (personalUpdateCallback) personalUpdateCallback(payload);
        });
    }

    function disconnect() {
        desiredServiceIds = [];
        joinedServiceIds = new Set();
        if (socket) {
            socket.removeAllListeners();
            socket.disconnect();
            socket = null;
        }
        setStatus("offline");
    }

    window.RealTimeQueue = {
        connect,
        setSubscriptions: updateSubscriptions,
        disconnect
    };
})();
