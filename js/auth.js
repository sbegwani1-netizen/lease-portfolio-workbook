// ======================================================
// Note Zero Authentication Module
// Handles all Supabase authentication
// ======================================================

console.log("✅ auth.js loaded");

const APP_PAGE = "app.html";
const LANDING_PAGE = "index.html";

/**
 * Login using email and password.
 *
 * @param {string} email
 * @param {string} password
 *
 * @returns {Promise<Object>}
 */
async function login(email, password) {

    try {

        const { data, error } =
            await window.supabaseClient.auth.signInWithPassword({

                email,
                password

            });

        if (error) {

            return {

                success: false,

                message: error.message

            };

        }

        return {

            success: true,

            user: data.user

        };

    }
    catch (error) {

        console.error(error);

        return {

            success: false,

            message: "Unable to connect to Note Zero."

        };

    }

}


/**
 * Logout current user.
 */
async function logout() {

    try {

        await window.supabaseClient.auth.signOut();

        window.location.replace(LANDING_PAGE);

    }
    catch (error) {

        console.error(error);

    }

}


/**
 * Returns the authenticated user.
 */
async function getCurrentUser() {

    const {

        data: { user },

        error

    } = await window.supabaseClient.auth.getUser();

    if (error) {

        return null;

    }

    return user;

}


/**
 * Returns the current session.
 */
async function getSession() {

    const {

        data: { session },

        error

    } = await window.supabaseClient.auth.getSession();

    if (error) {

        return null;

    }

    return session;

}


/**
 * Returns true if a user is logged in.
 */
async function isLoggedIn() {

    const session =
        await getSession();

    return session !== null;

}


/**
 * Redirects logged-in users to app.html.
 * Used only on index.html.
 */
async function redirectIfLoggedIn() {

    if (await isLoggedIn()) {

        window.location.replace(APP_PAGE);

    }

}


/**
 * Redirects anonymous users to landing page.
 * Used only on app.html.
 */
async function requireLogin() {

    if (!(await isLoggedIn())) {

        window.location.replace(LANDING_PAGE);

        return false;

    }

    return true;

}


/**
 * Sends a password reset email.
 */
async function resetPassword(email) {

    try {

        const { error } =
            await window.supabaseClient.auth.resetPasswordForEmail(

                email,

                {

                    redirectTo:
                        "https://notezero.in/"

                }

            );

        if (error) {

            return {

                success: false,

                message: error.message

            };

        }

        return {

            success: true,

            message:
                "Password reset email sent."

        };

    }
    catch (error) {

        console.error(error);

        return {

            success: false,

            message:
                "Unable to send password reset email."

        };

    }

}


/**
 * Automatically redirect authenticated users
 * away from the landing page.
 */
document.addEventListener(

    "DOMContentLoaded",

    async () => {

        const isLandingPage =

            window.location.pathname.endsWith("index.html") ||

            window.location.pathname === "/" ||

            window.location.pathname.endsWith("/");

        if (isLandingPage) {

            await redirectIfLoggedIn();

        }

    }

);