// ======================================================
// Note Zero Route Guard
// Protects authenticated pages
// ======================================================

document.addEventListener(

    "DOMContentLoaded",

    async () => {

        // Verify the user is logged in
        const authenticated =
            await requireLogin();

        if (!authenticated) {

            return;

        }

        // Load current user
        const user =
            await getCurrentUser();

        if (!user) {

            return;

        }

        initializeUserBar(user);

    }

);


/**
 * Displays the logged-in user's information.
 *
 * @param {Object} user
 */
function initializeUserBar(user) {

    const email =
        document.getElementById("userEmail");

    if (email) {

        email.textContent =
            user.email;

    }

    const logoutButton =
        document.getElementById("logoutBtn");

    if (logoutButton) {

        logoutButton.addEventListener(

            "click",

            async () => {

                const confirmed = confirm(
                    "Are you sure you want to logout?"
                );

                if (!confirmed) {

                    return;

                }

                await logout();

            }

        );

    }

}