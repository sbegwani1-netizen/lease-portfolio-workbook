/* ============================================================
   NOTE ZERO
   REQUEST MEMBER ACCESS
   ============================================================ */

/* ============================================================
   CONFIGURATION
   ============================================================ */

/* ============================================================
   PAGE SETUP
   ============================================================ */

document.getElementById("community-btn").href =
    "https://chat.whatsapp.com/EPJLmjKAnJSDp0kwF1mEdE?mode=wwc";

document.getElementById("year").textContent =
    new Date().getFullYear();

/* ============================================================
   ELEMENTS
   ============================================================ */

const form = document.getElementById("access-form");
const formCard = document.getElementById("form-card");
const confirmation = document.getElementById("confirmation");
const statusBox = document.getElementById("form-status");
const submitBtn = document.getElementById("submit-btn");
const submitText = document.getElementById("submit-text");

let submitting = false;

/* ============================================================
   VALIDATION RULES
   ============================================================ */

const RULES = [

    {
        id: "name",
        msg: "Enter your full name."
    },

    {
        id: "email",
        msg: "Enter your work email.",
        test: value =>
            /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value),
        bad: "Enter a valid email address."
    },

    {
        id: "phone",
        msg: "Enter your WhatsApp number.",
        test: value =>
            value.replace(/[^\d]/g, "").length >= 8,
        bad: "Enter a valid WhatsApp number."
    },

    {
        id: "role",
        msg: "Select your role."
    },

    {
        id: "organisation",
        msg: "Enter your organisation."
    },

    {
        id: "framework",
        msg: "Select your reporting framework."
    },

    {
        id: "linkedin",
        optional: true,
        test: value =>
            value === "" ||
            /^https?:\/\/.+/.test(value),
        bad: "Enter a valid LinkedIn URL."
    },

    {
        id: "consent",
        checkbox: true,
        msg: "Please provide your consent."
    }

];

/* ============================================================
   VALIDATION
   ============================================================ */

function setError(id, message) {

    const input =
        document.getElementById(id);

    const error =
        document.getElementById(id + "-error");

    input.setAttribute(
        "aria-invalid",
        message ? "true" : "false"
    );

    if (error) {

        error.textContent = message || "";

        error.classList.toggle(
            "is-shown",
            !!message
        );

    }

    return !message;

}

function validate() {

    let firstInvalid = null;

    RULES.forEach(rule => {

        const element =
            document.getElementById(rule.id);

        const value =
            rule.checkbox
                ? element.checked
                : element.value.trim();

        let message = "";

        if (rule.checkbox) {

            if (!value)
                message = rule.msg;

        }

        else if (!value && !rule.optional) {

            message = rule.msg;

        }

        else if (
            value &&
            rule.test &&
            !rule.test(value)
        ) {

            message = rule.bad;

        }

        setError(rule.id, message);

        if (message && !firstInvalid) {

            firstInvalid = element;

        }

    });

    return firstInvalid;

}

RULES.forEach(rule => {

    const element =
        document.getElementById(rule.id);

    const eventName =
        rule.checkbox ||
        element.tagName === "SELECT"
            ? "change"
            : "input";

    element.addEventListener(eventName, () => {

        if (
            element.getAttribute("aria-invalid") === "true"
        ) {

            setError(rule.id, "");

        }

    });

});

/* ============================================================
   STATUS
   ============================================================ */

function showStatus(message, type) {

    statusBox.textContent = message;

    statusBox.className =
        "form-status is-shown " + type;

}

function clearStatus() {

    statusBox.textContent = "";

    statusBox.className = "form-status";

}

function setLoading(value) {

    submitting = value;

    submitBtn.disabled = value;

    submitBtn.dataset.loading = value;

    submitText.textContent =
        value
            ? "Submitting..."
            : "Submit request";

}

/* ============================================================
   REQUEST REFERENCE
   ============================================================ */

function makeReference() {

    const year =
        new Date().getFullYear();

    const random =
        Math.random()
            .toString(36)
            .substring(2, 6)
            .toUpperCase();

    return `NZ-${year}-${random}`;

}

/* ============================================================
   FORM DATA
   ============================================================ */

function collect() {

    return {

        full_name:
            document.getElementById("name").value.trim(),

        work_email:
            document.getElementById("email").value.trim(),

        whatsapp:
            document.getElementById("phone").value.trim(),

        role:
            document.getElementById("role").value,

        organisation:
            document.getElementById("organisation").value.trim(),

        framework:
            document.getElementById("framework").value,

        experience:
            document.getElementById("experience").value,

        linkedin:
            document.getElementById("linkedin").value.trim(),

        question:
            document.getElementById("question").value.trim(),

        community:
            document.getElementById("community").value,

        consent:
            document.getElementById("consent").checked

    };

}

/* ============================================================
   SUPABASE
   ============================================================ */

async function submitAccessRequest(data) {

    const { error } =
        await window.supabaseClient
            .from("access_requests")
            .insert([data]);

    if (error) {

        return {

            success: false,

            message: error.message

        };

    }

    return {

        success: true

    };

}

/* ============================================================
   CONFIRMATION
   ============================================================ */

function showConfirmation(reference) {

    document.getElementById("ref-code").textContent =
        reference;

    formCard.hidden = true;

    confirmation.hidden = false;

    document.getElementById("confirm-focus").focus();

    window.scrollTo({

        top: 0,

        behavior: "smooth"

    });

}

/* ============================================================
   SUBMIT
   ============================================================ */

form.addEventListener("submit", async event => {

    event.preventDefault();

    if (submitting)
        return;

    clearStatus();

    if (
        document.getElementById("company-website").value
    ) {

        return;

    }

    const invalid =
        validate();

    if (invalid) {

        showStatus(

            "Please correct the highlighted fields.",

            "error"

        );

        invalid.focus();

        return;

    }

    const reference =
        makeReference();

    const data =
        collect();

    setLoading(true);

    try {

        const result =
            await submitAccessRequest(data);

        if (result.success) {

            showConfirmation(reference);

        }

        else {

            showStatus(

                result.message,

                "error"

            );

        }

    }

    catch (error) {

        console.error(error);

        showStatus(

            "Unable to submit your request.",

            "error"

        );

    }

    finally {

        setLoading(false);

    }

});