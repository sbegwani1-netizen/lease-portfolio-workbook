/* ============================================================
   NOTE ZERO
   SET PASSWORD
   ------------------------------------------------------------
   This page is used after a user accepts a Supabase invitation.
   The user creates their own password here.
   ============================================================ */

const form = document.getElementById("password-form");
const passwordInput = document.getElementById("password");
const confirmPasswordInput =
    document.getElementById("confirm-password");

const statusBox =
    document.getElementById("form-status");

const submitBtn =
    document.getElementById("set-password-btn");

const submitText =
    document.getElementById("set-password-text");

const successMessage =
    document.getElementById("success-message");

const formContainer =
    document.getElementById("password-form-container");

let submitting = false;


/* ============================================================
   STATUS
   ============================================================ */

function showStatus(message, type = "error") {

    statusBox.textContent = message;

    statusBox.className =
        "form-status is-shown " + type;

}

function clearStatus() {

    statusBox.textContent = "";

    statusBox.className = "form-status";

}


/* ============================================================
   LOADING
   ============================================================ */

function setLoading(value) {

    submitting = value;

    submitBtn.disabled = value;

    submitText.textContent =
        value
            ? "Saving..."
            : "Set password";

}


/* ============================================================
   PASSWORD VALIDATION
   ============================================================ */

function validatePassword(password) {

    if (!password) {

        return "Enter a password.";

    }

    if (password.length < 8) {

        return "Password must be at least 8 characters.";

    }

    return "";

}


/* ============================================================
   CHECK SUPABASE SESSION
   ============================================================ */

async function checkSession() {

    if (!window.supabaseClient) {

        showStatus(
            "Unable to connect to Note Zero.",
            "error"
        );

        return false;

    }

    const {
        data,
        error
    } =
        await window.supabaseClient.auth.getSession();

    if (error) {

        console.error(
            "Session error:",
            error
        );

        showStatus(
            "Unable to verify your invitation.",
            "error"
        );

        return false;

    }

    if (!data.session) {

        showStatus(
            "This invitation is invalid or has expired. Please request a new invitation.",
            "error"
        );

        return false;

    }

    return true;

}


/* ============================================================
   SET PASSWORD
   ============================================================ */

form.addEventListener(
    "submit",
    async event => {

        event.preventDefault();

        if (submitting) {

            return;

        }

        clearStatus();

        const password =
            passwordInput.value;

        const confirmPassword =
            confirmPasswordInput.value;


        /* Password validation */

        const passwordError =
            validatePassword(password);

        if (passwordError) {

            showStatus(
                passwordError,
                "error"
            );

            passwordInput.focus();

            return;

        }


        /* Password confirmation */

        if (password !== confirmPassword) {

            showStatus(
                "Passwords do not match.",
                "error"
            );

            confirmPasswordInput.focus();

            return;

        }


        /* Make sure an authenticated session exists */

        const sessionAvailable =
            await checkSession();

        if (!sessionAvailable) {

            return;

        }


        setLoading(true);


        try {

            const {
                data,
                error
            } =
                await window.supabaseClient.auth.updateUser({

                    password: password

                });


            if (error) {

                console.error(
                    "Password update error:",
                    error
                );

                showStatus(
                    error.message ||
                    "Unable to set your password.",
                    "error"
                );

                return;

            }


            console.log(
                "Password successfully created."
            );


            /* Clear password fields */

            passwordInput.value = "";

            confirmPasswordInput.value = "";


            /* Show success */

            formContainer.hidden = true;

            successMessage.hidden = false;


            /*
             * Give the user a moment to see the
             * confirmation before opening the app.
             */

            setTimeout(() => {

                window.location.replace(
                    "app.html"
                );

            }, 1200);

        }

        catch (error) {

            console.error(
                "Unexpected password error:",
                error
            );

            showStatus(
                "Unable to set your password. Please try again.",
                "error"
            );

        }

        finally {

            setLoading(false);

        }

    }
);


/* ============================================================
   INITIALIZE
   ============================================================ */

document.addEventListener(
    "DOMContentLoaded",
    async () => {

        console.log(
            "Set-password page loaded."
        );

        await checkSession();

    }
);