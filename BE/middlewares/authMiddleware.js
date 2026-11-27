const jwt = require('jsonwebtoken');
const prisma = require('../config/prisma');
const userModel = require('../models/userModel');

// Tạm tắt bước xác thực ở chế độ Demo/Trải nghiệm (đặt DEMO_BYPASS_AUTH=false trong BE/.env để bật lại xác thực)
const DEMO_BYPASS_AUTH = String(process.env.DEMO_BYPASS_AUTH || 'true').toLowerCase() !== 'false';
const demoUserCache = new Map();

const resolveDemoRoleForRequest = (req) => {
    const path = `${req.baseUrl || ''}${req.path || ''}`.toLowerCase();
    if (path.includes('/driver')) return { roleId: 4, roleName: 'DRIVER' };
    if (path.includes('/manager')) return { roleId: 2, roleName: 'MANAGER' };
    if (path.includes('/admin')) return { roleId: 1, roleName: 'ADMINISTRATOR' };
    return { roleId: 3, roleName: 'DISPATCHER' };
};

const getDemoUserByRole = async (roleId, roleName) => {
    const cached = demoUserCache.get(roleId);
    if (cached && Date.now() - cached.ts < 60000) {
        return cached.user;
    }
    try {
        const dbUser = await prisma.users.findFirst({
            where: { role_id: BigInt(roleId), status: 'ACTIVE' },
            orderBy: { id: 'asc' },
            select: { id: true, username: true, full_name: true, email: true, role_id: true }
        });
        const resolved = dbUser
            ? {
                  id: Number(dbUser.id),
                  username: dbUser.username,
                  full_name: dbUser.full_name,
                  email: dbUser.email,
                  role_id: Number(dbUser.role_id),
                  role: roleName,
                  is_demo_bypass: true
              }
            : { id: roleId, username: `demo_${roleName.toLowerCase()}`, full_name: `Demo ${roleName}`, role_id: roleId, role: roleName, is_demo_bypass: true };
        demoUserCache.set(roleId, { user: resolved, ts: Date.now() });
        return resolved;
    } catch {
        return { id: roleId, username: `demo_${roleName.toLowerCase()}`, full_name: `Demo ${roleName}`, role_id: roleId, role: roleName, is_demo_bypass: true };
    }
};

let maintenanceCache = {
    value: false,
    timestamp: 0
};

const isMaintenanceActive = async () => {
    const now = Date.now();
    if (now - maintenanceCache.timestamp < 5000) {
        return maintenanceCache.value;
    }
    try {
        const setting = await prisma.system_settings.findUnique({
            where: { key: "maintenance_mode" },
            select: { value: true }
        });
        maintenanceCache.value = Boolean(setting && (setting.value === "true" || setting.value === true));
        maintenanceCache.timestamp = now;
        return maintenanceCache.value;
    } catch (err) {
        return false;
    }
};

const requireAuth = async (req, res, next) => {
    let decoded;
    try {
        let token = req.cookies?.token;

        if (!token && req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
            token = req.headers.authorization.split(' ')[1];
        }

        if (!token) {
            if (DEMO_BYPASS_AUTH) {
                const { roleId, roleName } = resolveDemoRoleForRequest(req);
                req.user = await getDemoUserByRole(roleId, roleName);
                return next();
            }
            return res.status(401).json({
                message: 'Authentication required'
            });
        }

        decoded = jwt.verify(
            token,
            process.env.JWT_SECRET
        );
    } catch (error) {
        if (DEMO_BYPASS_AUTH) {
            const { roleId, roleName } = resolveDemoRoleForRequest(req);
            req.user = await getDemoUserByRole(roleId, roleName);
            return next();
        }
        return res.status(401).json({
            message: 'Invalid or expired token'
        });
    }

    try {
        const sessionState = await userModel.getAuthSessionState(decoded.id);
        const passwordChangedAt = sessionState?.password_changed_at
            ? new Date(sessionState.password_changed_at).getTime()
            : 0;

        if (
            !sessionState ||
            String(sessionState.status).toUpperCase() !== 'ACTIVE' ||
            Number(decoded.pwdv || 0) !== passwordChangedAt
        ) {
            return res.status(401).json({
                message: 'Invalid or expired token'
            });
        }

        // Kiểm tra nếu vai trò đã bị thay đổi trong DB so với token JWT (BUG-ADM-18)
        const dbRoleId = Number(sessionState.role_id);
        const tokenRoleId = Number(decoded.role_id);
        if (dbRoleId && dbRoleId !== tokenRoleId) {
            return res.status(401).json({
                message: "User role has been updated. Please log in again.",
                code: "ROLE_CHANGED"
            });
        }

        // Kiểm tra chế độ bảo trì hệ thống (Report 4 / MSG86)
        if (dbRoleId !== 1) {
            const maintenance = await isMaintenanceActive();
            if (maintenance) {
                return res.status(403).json({
                    message: "Hệ thống đang bảo trì. Vui lòng quay lại sau.",
                    code: "MSG86"
                });
            }
        }

        req.user = {
            ...decoded,
            role_id: dbRoleId || tokenRoleId,
            role: sessionState.role?.name || decoded.role
        };
        return next();
    } catch (error) {
        console.error('Authentication session check failed:', {
            name: error.name,
            code: error.code || null
        });
        return res.status(500).json({
            message: 'Internal server error'
        });
    }
};

const requireRole = (roles, permissionKey = null) => {
    return async (req, res, next) => {
        if (!req.user) {
            return res.status(403).json({ message: "Forbidden: No user in request" });
        }
        
        const userRoleId = Number(req.user.role_id);
        if (userRoleId === 1) return next(); // Administrator luôn có toàn quyền

        const roleMap = {
            1: "ADMINISTRATOR",
            2: "MANAGER",
            3: "DISPATCHER",
            4: "DRIVER"
        };
        const userRoleName = roleMap[userRoleId] || req.user.role || "";
        
        const normalizedRoles = Array.isArray(roles) ? roles : [roles];
        
        const hasPermission = normalizedRoles.some(r => {
            if (typeof r === "number") return r === userRoleId;
            if (String(r).toUpperCase() === "ADMIN" && (userRoleId === 1 || userRoleName === "ADMINISTRATOR")) return true;
            return String(r).toUpperCase() === userRoleName.toUpperCase();
        });

        if (hasPermission) {
            return next();
        }

        // Kiểm tra quyền xem chéo (Read-Only) đối với phương thức đọc (GET / HEAD)
        if (permissionKey && (req.method === 'GET' || req.method === 'HEAD')) {
            try {
                const keys = Array.isArray(permissionKey) ? permissionKey : [permissionKey];
                const rolePerms = await prisma.role_permissions.findMany({
                    where: {
                        role_id: BigInt(userRoleId),
                        permissions: {
                            key: { in: keys }
                        }
                    },
                    select: { permission_id: true }
                });

                if (rolePerms && rolePerms.length > 0) {
                    req.isReadOnly = true;
                    return next();
                }
            } catch (permErr) {
                console.warn('Cross-role permission check error:', permErr.message);
            }
        }
        
        return res.status(403).json({
            message: "Forbidden: You do not have permission to access this resource",
            code: "MSG30"
        });
    };
};

module.exports = { requireAuth, requireRole };
