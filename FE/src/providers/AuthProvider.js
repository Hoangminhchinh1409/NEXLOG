"use client";

import React, {
    createContext,
    useContext,
    useState,
    useEffect,
    useRef,
} from "react";

import { useRouter, usePathname } from "next/navigation";
import { API_ENDPOINTS } from "../api/apiConfig";
import {
    fetchWithAuth,
    fetchWithoutAuth,
} from "../api/apiClient";

const DEMO_BYPASS_AUTH = process.env.NEXT_PUBLIC_DEMO_BYPASS_AUTH !== "false";

const ALL_DEMO_PERMISSIONS = [
    "ORDER_MANAGE",
    "ORDER_ASSIGN",
    "TRIP_MONITOR",
    "CONTRACT_MANAGE",
    "INCIDENT_MANAGE",
    "FLEET_MANAGE",
    "DRIVER_SHIFT_MANAGE",
    "VENDOR_MANAGE",
    "NEWS_MANAGE",
];

const buildDemoUserForPath = (pathname = "") => {
    const p = String(pathname || "").toLowerCase();
    if (p.startsWith("/driver")) {
        return {
            id: null,
            role_id: 4,
            role: "DRIVER",
            role_name: "Tài xế (Demo)",
            full_name: "Tài xế trải nghiệm",
            name: "Tài xế trải nghiệm",
            permissions: ALL_DEMO_PERMISSIONS,
            is_demo_bypass: true,
        };
    }
    if (p.startsWith("/manager")) {
        return {
            id: null,
            role_id: 2,
            role: "MANAGER",
            role_name: "Quản lý (Demo)",
            full_name: "Quản lý trải nghiệm",
            name: "Quản lý trải nghiệm",
            permissions: ALL_DEMO_PERMISSIONS,
            is_demo_bypass: true,
        };
    }
    if (p.startsWith("/admin")) {
        return {
            id: null,
            role_id: 1,
            role: "ADMINISTRATOR",
            role_name: "Quản trị viên (Demo)",
            full_name: "Admin trải nghiệm",
            name: "Admin trải nghiệm",
            permissions: ALL_DEMO_PERMISSIONS,
            is_demo_bypass: true,
        };
    }
    return {
        id: null,
        role_id: 3,
        role: "DISPATCHER",
        role_name: "Điều phối viên (Demo)",
        full_name: "Điều phối trải nghiệm",
        name: "Điều phối trải nghiệm",
        permissions: ALL_DEMO_PERMISSIONS,
        is_demo_bypass: true,
    };
};

const DEFAULT_AUTH_CONTEXT = {
    user: null,
    login: async () => {},
    logout: async () => {},
    loading: false,
    hasRole: () => false,
    hasPermission: () => false,
    isReadOnly: () => false,
    getPermissionLevel: () => 'NONE',
    refreshUser: async () => {},
    setUser: () => {},
};

const AuthContext = createContext(DEFAULT_AUTH_CONTEXT);
const USER_CACHE_KEY = "nexlog_cached_user";

const readCachedUser = () => {
    if (typeof window === "undefined") return null;
    try {
        const raw = window.sessionStorage.getItem(USER_CACHE_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch {
        return null;
    }
};

const writeCachedUser = (userObj) => {
    if (typeof window === "undefined") return;
    try {
        if (userObj) {
            window.sessionStorage.setItem(USER_CACHE_KEY, JSON.stringify(userObj));
        } else {
            window.sessionStorage.removeItem(USER_CACHE_KEY);
        }
    } catch {
        // ignore storage quota errors
    }
};

export const useAuth = () => {
    const context = useContext(AuthContext);
    return context || DEFAULT_AUTH_CONTEXT;
};

export const AuthProvider = ({ children }) => {
    // Khởi tạo đồng nhất giữa Server & Client để tránh lỗi Hydration Mismatch của Next.js
    const [user, setUserState] = useState(null);
    const [loading, setLoading] = useState(true);

    const router = useRouter();
    const pathname = usePathname();

    // Đánh dấu user đã thực hiện login/logout
    const authActionRef = useRef(false);

    const effectiveUser =
        user || (DEMO_BYPASS_AUTH ? buildDemoUserForPath(pathname) : null);

    const setUser = (nextUser) => {
        setUserState((prev) => {
            const resolved = typeof nextUser === "function" ? nextUser(prev) : nextUser;
            writeCachedUser(resolved);
            return resolved;
        });
    };

    // Kiểm tra đăng nhập khi mở ứng dụng
    useEffect(() => {
        const initializeAuth = async () => {
            // Nạp ngay từ sessionStorage sau khi Hydrate xong (0ms, không cần chờ mạng)
            const cached = readCachedUser();
            if (cached) {
                setUserState(cached);
                setLoading(false);
            }

            try {
                const data = await fetchWithAuth(
                    API_ENDPOINTS.AUTH.ME
                );

                if (!authActionRef.current) {
                    setUser(data.user);
                }
            } catch {
                if (!authActionRef.current) {
                    setUser(null);
                }
            } finally {
                setLoading(false);
            }
        };

        initializeAuth();
    }, []);

    // Chuyển hướng theo role
    const redirectByRole = (roleId) => {
        switch (Number(roleId)) {
            case 1:
                router.push("/admin");
                break;

            case 2:
                router.push("/manager");
                break;

            case 3:
                router.push("/dispatcher");
                break;

            case 4:
                router.push("/driver");
                break;

            default:
                router.push("/");
        }
    };

    // Đăng nhập
    const login = async (identifier, password) => {
        const data = await fetchWithoutAuth(
            API_ENDPOINTS.AUTH.LOGIN,
            {
                method: "POST",
                body: JSON.stringify({
                    identifier,
                    password,
                }),
            }
        );

        authActionRef.current = true;
        setUser(data.user);
        redirectByRole(data.user.role_id);

        return data;
    };

    // Đăng xuất
    const logout = async () => {
        try {
            await fetchWithAuth(
                API_ENDPOINTS.AUTH.LOGOUT,
                {
                    method: "POST",
                }
            );
        } finally {
            authActionRef.current = true;
            setUser(null);
            router.push("/login");
        }
    };

    const refreshUser = async () => {
        const data = await fetchWithAuth(API_ENDPOINTS.AUTH.ME);
        setUser(data.user);
        return data.user;
    };

    // Kiểm tra quyền
    const hasRole = (allowedRoles) => {
        if (DEMO_BYPASS_AUTH) return true;
        if (!effectiveUser) return false;
        return allowedRoles.includes(effectiveUser.role_id);
    };

    // Kiểm tra quyền theo Ma trận phân quyền (RBAC)
    const hasPermission = (permissionKey) => {
        if (DEMO_BYPASS_AUTH) return true;
        if (!effectiveUser) return false;
        if (Number(effectiveUser.role_id) === 1) return true; // Administrator luôn có full quyền
        return Array.isArray(effectiveUser.permissions) && effectiveUser.permissions.includes(permissionKey);
    };

    const isReadOnly = (permissionKey) => {
        if (DEMO_BYPASS_AUTH) return false;
        if (!effectiveUser) return true;
        if (Number(effectiveUser.role_id) === 1) return false;
        return effectiveUser.permissions_detail?.[permissionKey] === 'READ_ONLY';
    };

    const getPermissionLevel = (permissionKey) => {
        if (DEMO_BYPASS_AUTH) return 'FULL';
        if (!effectiveUser) return 'NONE';
        if (Number(effectiveUser.role_id) === 1) return 'FULL';
        return effectiveUser.permissions_detail?.[permissionKey] || 'NONE';
    };

    return (
        <AuthContext.Provider
            value={{
                user: effectiveUser,
                login,
                logout,
                loading: DEMO_BYPASS_AUTH ? false : loading,
                hasRole,
                hasPermission,
                isReadOnly,
                getPermissionLevel,
                refreshUser,
                setUser,
            }}
        >
            {children}
        </AuthContext.Provider>
    );
};
