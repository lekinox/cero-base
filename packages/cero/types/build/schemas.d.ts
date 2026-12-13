export declare const main: {
    'del-by-id': {
        id: import("@cero-base/core").Prim;
    };
    writer: {
        master: import("@cero-base/core").Prim;
        writer: import("@cero-base/core").Prim;
        proof: import("@cero-base/core").Prim;
        isIndexer: import("@cero-base/core").Prim;
        ts: import("@cero-base/core").Prim;
        memberId: import("@cero-base/core").Prim;
        role: import("@cero-base/core").Prim;
    };
    counter: {
        name: import("@cero-base/core").Prim;
        value: import("@cero-base/core").Prim;
    };
    member: {
        id: import("@cero-base/core").Prim;
        key: import("@cero-base/core").Prim;
        role: import("@cero-base/core").Prim;
        name: import("@cero-base/core").Prim;
        createdAt: import("@cero-base/core").Prim;
        updatedAt: import("@cero-base/core").Prim;
        index: import("@cero-base/core").Prim;
    };
    device: {
        id: import("@cero-base/core").Prim;
        memberId: import("@cero-base/core").Prim;
        name: import("@cero-base/core").Prim;
        isMobile: import("@cero-base/core").Prim;
        createdAt: import("@cero-base/core").Prim;
        updatedAt: import("@cero-base/core").Prim;
        index: import("@cero-base/core").Prim;
        key: import("@cero-base/core").Prim;
        proof: import("@cero-base/core").Prim;
        chain: import("@cero-base/core").Prim;
    };
    invite: {
        id: import("@cero-base/core").Prim;
        role: import("@cero-base/core").Prim;
        expires: import("@cero-base/core").Prim;
        reuse: import("@cero-base/core").Prim;
        createdAt: import("@cero-base/core").Prim;
        index: import("@cero-base/core").Prim;
        confirm: import("@cero-base/core").Prim;
        secret: import("@cero-base/core").Prim;
        to: import("@cero-base/core").Prim;
        keys: import("@cero-base/core").Prim;
    };
    handle: {
        id: import("@cero-base/core").Prim;
        type: import("@cero-base/core").Prim;
        key: import("@cero-base/core").Prim;
        encryptionKey: import("@cero-base/core").Prim;
        name: import("@cero-base/core").Prim;
        createdAt: import("@cero-base/core").Prim;
        updatedAt: import("@cero-base/core").Prim;
        index: import("@cero-base/core").Prim;
        epochs: import("@cero-base/core").Prim;
        state: import("@cero-base/core").Prim;
        reason: import("@cero-base/core").Prim;
        by: import("@cero-base/core").Prim;
        invite: import("@cero-base/core").Prim;
        writer: import("@cero-base/core").Prim;
    };
    file: {
        id: import("@cero-base/core").Prim;
        memberId: import("@cero-base/core").Prim;
        name: import("@cero-base/core").Prim;
        createdAt: import("@cero-base/core").Prim;
        updatedAt: import("@cero-base/core").Prim;
        index: import("@cero-base/core").Prim;
        stamp: import("@cero-base/core").Prim;
        from: import("@cero-base/core").Prim;
    };
    epoch: {
        epoch: import("@cero-base/core").Prim;
        wrapped: import("@cero-base/core").Prim;
        createdAt: import("@cero-base/core").Prim;
        commit: import("@cero-base/core").Prim;
        stamp: import("@cero-base/core").Prim;
        aside: import("@cero-base/core").Prim;
    };
    join: {
        box: import("@cero-base/core").Prim;
        invite: import("@cero-base/core").Prim;
    };
    accept: {
        id: import("@cero-base/core").Prim;
        role: import("@cero-base/core").Prim;
        proof: import("@cero-base/core").Prim;
    };
    request: {
        id: import("@cero-base/core").Prim;
        identity: import("@cero-base/core").Prim;
        invite: import("@cero-base/core").Prim;
        reply: import("@cero-base/core").Prim;
        createdAt: import("@cero-base/core").Prim;
        index: import("@cero-base/core").Prim;
        admitted: import("@cero-base/core").Prim;
        expires: import("@cero-base/core").Prim;
        role: import("@cero-base/core").Prim;
        key: import("@cero-base/core").Prim;
        promised: import("@cero-base/core").Prim;
        proof: import("@cero-base/core").Prim;
        accepted: import("@cero-base/core").Prim;
    };
    removal: {
        id: import("@cero-base/core").Prim;
        index: import("@cero-base/core").Prim;
        by: import("@cero-base/core").Prim;
        removed: import("@cero-base/core").Prim;
        standing: import("@cero-base/core").Prim;
        spent: import("@cero-base/core").Prim;
    };
    status: {
        role: import("@cero-base/core").Prim;
        writable: import("@cero-base/core").Prim;
        epoch: import("@cero-base/core").Prim;
        suspended: import("@cero-base/core").Prim;
        behind: import("@cero-base/core").Prim;
        version: import("@cero-base/core").Prim;
        nearby: import("@cero-base/core").Prim;
        owed: import("@cero-base/core").Prim;
    };
    peer: {
        id: import("@cero-base/core").Prim;
        name: import("@cero-base/core").Prim;
        isMobile: import("@cero-base/core").Prim;
        device: import("@cero-base/core").Prim;
    };
    refusal: {
        id: import("@cero-base/core").Prim;
        reply: import("@cero-base/core").Prim;
        reason: import("@cero-base/core").Prim;
        expires: import("@cero-base/core").Prim;
        invite: import("@cero-base/core").Prim;
        spent: import("@cero-base/core").Prim;
        identity: import("@cero-base/core").Prim;
    };
    spent: {
        id: import("@cero-base/core").Prim;
        reason: import("@cero-base/core").Prim;
        expires: import("@cero-base/core").Prim;
        secret: import("@cero-base/core").Prim;
        confirm: import("@cero-base/core").Prim;
    };
    owed: {
        id: import("@cero-base/core").Prim;
        reply: import("@cero-base/core").Prim;
    };
    deny: {
        id: import("@cero-base/core").Prim;
        reason: import("@cero-base/core").Prim;
    };
    topic: {
        id: import("@cero-base/core").Prim;
        handle: import("@cero-base/core").Prim;
        type: import("@cero-base/core").Prim;
        name: import("@cero-base/core").Prim;
    };
    upgrade: {
        version: import("@cero-base/core").Prim;
    };
    revoke: {
        removed: import("@cero-base/core").Prim;
        standing: import("@cero-base/core").Prim;
        proof: import("@cero-base/core").Prim;
    };
    pass: {
        id: import("@cero-base/core").Prim;
        to: import("@cero-base/core").Prim;
        by: import("@cero-base/core").Prim;
        pass: import("@cero-base/core").Prim;
        createdAt: import("@cero-base/core").Prim;
    };
    'line-peer': {
        id: import("@cero-base/core").Prim;
        member: import("@cero-base/core").Prim;
        audio: import("@cero-base/core").Prim;
        video: import("@cero-base/core").Prim;
        sharing: import("@cero-base/core").Prim;
        connected: import("@cero-base/core").Prim;
        reconnecting: import("@cero-base/core").Prim;
        level: import("@cero-base/core").Prim;
    };
    'line-lanes': {
        id: import("@cero-base/core").Prim;
        audio: import("@cero-base/core").Prim;
        video: import("@cero-base/core").Prim;
        screen: import("@cero-base/core").Prim;
    };
    'line-port': {
        id: import("@cero-base/core").Prim;
        port: import("@cero-base/core").Prim;
        seq: import("@cero-base/core").Prim;
        type: import("@cero-base/core").Prim;
        sdp: import("@cero-base/core").Prim;
    };
};
export declare const local: {
    master: {
        seed: import("@cero-base/core").Prim;
    };
    device: {
        publicKey: import("@cero-base/core").Prim;
        secretKey: import("@cero-base/core").Prim;
        proof: import("@cero-base/core").Prim;
        identity: import("@cero-base/core").Prim;
        encryptionKey: import("@cero-base/core").Prim;
    };
    keypair: {
        publicKey: import("@cero-base/core").Prim;
        secretKey: import("@cero-base/core").Prim;
        setup: import("@cero-base/core").Prim;
    };
    'handle-keypair': {
        id: import("@cero-base/core").Prim;
        publicKey: import("@cero-base/core").Prim;
        secretKey: import("@cero-base/core").Prim;
        encryptionKey: import("@cero-base/core").Prim;
        invite: import("@cero-base/core").Prim;
        used: import("@cero-base/core").Prim;
        told: import("@cero-base/core").Prim;
        stamp: import("@cero-base/core").Prim;
        waited: import("@cero-base/core").Prim;
    };
    serving: {
        id: import("@cero-base/core").Prim;
        type: import("@cero-base/core").Prim;
    };
    join: {
        id: import("@cero-base/core").Prim;
        type: import("@cero-base/core").Prim;
        invite: import("@cero-base/core").Prim;
        publicKey: import("@cero-base/core").Prim;
        secretKey: import("@cero-base/core").Prim;
        key: import("@cero-base/core").Prim;
        encryptionKey: import("@cero-base/core").Prim;
        epochs: import("@cero-base/core").Prim;
        device: import("@cero-base/core").Prim;
        proof: import("@cero-base/core").Prim;
    };
    mail: {
        id: import("@cero-base/core").Prim;
        address: import("@cero-base/core").Prim;
        message: import("@cero-base/core").Prim;
        mirrors: import("@cero-base/core").Prim;
        name: import("@cero-base/core").Prim;
        erase: import("@cero-base/core").Prim;
        fetched: import("@cero-base/core").Prim;
        handled: import("@cero-base/core").Prim;
        sealed: import("@cero-base/core").Prim;
        createdAt: import("@cero-base/core").Prim;
    };
    environment: {
        channel: import("@cero-base/core").Prim;
    };
    subscription: {
        id: import("@cero-base/core").Prim;
        handle: import("@cero-base/core").Prim;
        type: import("@cero-base/core").Prim;
        key: import("@cero-base/core").Prim;
        name: import("@cero-base/core").Prim;
        encryptionKey: import("@cero-base/core").Prim;
        epochs: import("@cero-base/core").Prim;
        writers: import("@cero-base/core").Prim;
    };
    told: {
        removed: import("@cero-base/core").Prim;
        standing: import("@cero-base/core").Prim;
        stamp: import("@cero-base/core").Prim;
    };
    ask: {
        id: import("@cero-base/core").Prim;
        handle: import("@cero-base/core").Prim;
        type: import("@cero-base/core").Prim;
        invite: import("@cero-base/core").Prim;
        publicKey: import("@cero-base/core").Prim;
        secretKey: import("@cero-base/core").Prim;
        createdAt: import("@cero-base/core").Prim;
    };
};
export declare const contract: {
    version: number;
};
export declare const rpc: {
    'req-empty': {
        ok: import("@cero-base/core").Prim;
    };
    'req-restore': {
        phrase: import("@cero-base/core").Prim;
        from: import("@cero-base/core").Prim;
    };
    'req-link': {
        invite: import("@cero-base/core").Prim;
        from: import("@cero-base/core").Prim;
    };
    'req-row': {
        handle: import("@cero-base/core").Prim;
        ref: import("@cero-base/core").Prim;
        data: import("@cero-base/core").Prim;
        local: import("@cero-base/core").Prim;
        noUpsert: import("@cero-base/core").Prim;
        fields: {
            prim: string;
            required?: boolean;
            later?: boolean;
            array: boolean;
        };
    };
    'req-id': {
        handle: import("@cero-base/core").Prim;
        ref: import("@cero-base/core").Prim;
        id: import("@cero-base/core").Prim;
        local: import("@cero-base/core").Prim;
    };
    'req-query': {
        handle: import("@cero-base/core").Prim;
        ref: import("@cero-base/core").Prim;
        query: import("@cero-base/core").Prim;
        local: import("@cero-base/core").Prim;
    };
    'req-call': {
        handle: import("@cero-base/core").Prim;
        op: import("@cero-base/core").Prim;
        data: import("@cero-base/core").Prim;
    };
    'req-verb': {
        handle: import("@cero-base/core").Prim;
        verb: import("@cero-base/core").Prim;
        args: import("@cero-base/core").Prim;
    };
    'req-join': {
        parent: import("@cero-base/core").Prim;
        ref: import("@cero-base/core").Prim;
        invite: import("@cero-base/core").Prim;
    };
    'req-open': {
        parent: import("@cero-base/core").Prim;
        row: import("@cero-base/core").Prim;
        type: import("@cero-base/core").Prim;
    };
    'req-handle': {
        handle: import("@cero-base/core").Prim;
    };
    'res-data': {
        data: import("@cero-base/core").Prim;
    };
    'res-rows': {
        data: import("@cero-base/core").Prim;
        total: import("@cero-base/core").Prim;
        size: import("@cero-base/core").Prim;
        start: import("@cero-base/core").Prim;
        drop: import("@cero-base/core").Prim;
    };
    'res-handle': {
        id: import("@cero-base/core").Prim;
        type: import("@cero-base/core").Prim;
        name: import("@cero-base/core").Prim;
        denied: import("@cero-base/core").Prim;
        reason: import("@cero-base/core").Prim;
    };
    'req-add-file': {
        handle: import("@cero-base/core").Prim;
        data: import("@cero-base/core").Prim;
        name: import("@cero-base/core").Prim;
        type: import("@cero-base/core").Prim;
    };
    'res-identity': {
        id: import("@cero-base/core").Prim;
        deviceId: import("@cero-base/core").Prim;
        fileBase: import("@cero-base/core").Prim;
        fileToken: import("@cero-base/core").Prim;
        deviceName: import("@cero-base/core").Prim;
    };
    'res-link': {
        request: import("@cero-base/core").Prim;
        id: import("@cero-base/core").Prim;
        deviceId: import("@cero-base/core").Prim;
        deviceName: import("@cero-base/core").Prim;
        fileBase: import("@cero-base/core").Prim;
        fileToken: import("@cero-base/core").Prim;
    };
    'res-ok': {
        ok: import("@cero-base/core").Prim;
    };
    'res-error': {
        message: import("@cero-base/core").Prim;
        code: import("@cero-base/core").Prim;
        stack: import("@cero-base/core").Prim;
        reason: import("@cero-base/core").Prim;
    };
};
