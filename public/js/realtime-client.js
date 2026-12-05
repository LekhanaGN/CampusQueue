(function () {
    let socket = null;
    let subscribedServiceIds = [];
    let queueUpdateCallback = null;
    let personalUpdateCallback = null;
    let statusCallback = null;
    let lastStatus = "";

    function setStatus(status) {
        if (status === lastStatus) return;
        lastStatus = status;
        if (statusCallback) statusCallback(status);
    }

    function updateSubscriptions(serviceIds) {
        if (!socket || !socket.connected) {
            subscribedServiceIds = serviceIds.map(Number).filter(Number.isInteger);
            return;
        }

        const nextIds = new Set(
            serviceIds.map(Number).filter((id) => Number.isInteger(id) && id > 0)
        );

        subscribedServiceIds.forEach((serviceId) => {
            if (!nextIds.has(serviceId)) {
                socket.emit("queue:unsubscribe", { serviceId });
            }
        });

        nextIds.forEach((serviceId) => {
            if (!subscribedServiceIds.includes(serviceId)) {
                socket.emit("queue:subscribe", { serviceId });
            }
        });

        subscribedServiceIds = Array.from(nextIds);
    }

    function connect(options) {
        if (!window.io) return;
        if (socket) socket.disconnect();

        queueUpdateCallback = options.onQueueUpdate || null;
        personalUpdateCallback = options.onPersonalUpdate || null;
        statusCallback = options.onStatusChange || null;
        subscribedServiceIds = (options.serviceIds || []).map(Number);

        socket = window.io({
            auth: { token: options.token },
            transports: ["websocket", "polling"]
        });

        socket.on("connect", () => {
            setStatus("live");
            updateSubscriptions(subscribedServiceIds);
        });

        socket.on("disconnect", () => {
            setStatus("offline");
        });

        socket.on("reconnect_attempt", () => {
            setStatus("reconnecting");
        });

        socket.on("connect_error", () => {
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
        subscribedServiceIds = [];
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
