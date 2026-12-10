(() => {
  "use strict";

  const SUPABASE_URL = "https://psssnpaeauvdznvgdhgk.supabase.co";
  const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_aqMsV0EjRnADedUM0zSKJQ_T8BMadr6";
  // Set this to the owner's anonymous auth user ID after the first sign-in.
  // It is intentionally not guessed: the Owner achievement must not be claimable by every visitor.
  const OWNER_USER_ID = "b8ea278f-e444-4d56-84a0-d317de945c7a";

  const status = document.getElementById("authStatus");
  const ownerBadge = document.getElementById("ownerAchievement");

  function setStatus(message, state) {
    if (!status) return;
    status.textContent = message;
    status.dataset.state = state || "neutral";
  }

  const copyButton = document.getElementById("copyProfileId");
  if (copyButton) {
    copyButton.addEventListener("click", async () => {
      const id = window.MBB_AUTH && window.MBB_AUTH.userId;
      if (!id) return;
      try {
        await navigator.clipboard.writeText(id);
        copyButton.textContent = "ID copied";
        setTimeout(() => { copyButton.textContent = "Copy profile ID"; }, 1800);
      } catch {
        copyButton.textContent = "Copy unavailable";
      }
    });
  }

  async function start() {
    if (!window.supabase || typeof window.supabase.createClient !== "function") {
      setStatus("Sign-in library unavailable", "error");
      return;
    }

    const client = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
    window.MBB_AUTH = {
      client,
      userId: null,
      isAnonymous: false
    };

    function applyUser(user) {
      const isAnonymous = !!(user && user.is_anonymous);
      window.MBB_AUTH.userId = user ? user.id : null;
      window.MBB_AUTH.isAnonymous = isAnonymous;
      if (user && OWNER_USER_ID && user.id === OWNER_USER_ID && ownerBadge) {
        ownerBadge.hidden = false;
      } else if (ownerBadge) {
        ownerBadge.hidden = true;
      }
      if (user) {
        setStatus(isAnonymous ? "Anonymous profile ready" : "Profile connected", "ready");
      } else {
        setStatus("Connecting profile…", "loading");
      }
    }

    const { data: sessionData, error: sessionError } = await client.auth.getSession();
    if (sessionError) {
      console.error("MyBikeBuddy session error:", sessionError);
      setStatus("Profile unavailable", "error");
      return;
    }

    if (sessionData.session && sessionData.session.user) {
      applyUser(sessionData.session.user);
    } else {
      setStatus("Creating private guest profile…", "loading");
      const { data, error } = await client.auth.signInAnonymously();
      if (error) {
        console.error("MyBikeBuddy anonymous sign-in error:", error);
        setStatus("Enable anonymous sign-ins in Supabase", "error");
        return;
      }
      applyUser(data.user || data.session?.user || null);
    }

    client.auth.onAuthStateChange((_event, session) => {
      applyUser(session?.user || null);
    });
  }

  start().catch(error => {
    console.error("MyBikeBuddy auth startup failed:", error);
    setStatus("Profile unavailable", "error");
  });
})();
