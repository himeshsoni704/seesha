import java.net.URI;
import java.net.http.*;
import java.util.concurrent.TimeUnit;
import org.mira.cast.Pairing;
import org.mira.cast.PhoneHost;
import org.mira.cast.Signaling;

/** The phone's host, driven by the same bridge code that an Android viewer uses. */
class Phone {
    static String control(String base, String path, String body) throws Exception {
        var request = HttpRequest.newBuilder(URI.create(base + path)).header("X-Mira", "1")
                .version(HttpClient.Version.HTTP_1_1);
        if (body != null) request.POST(HttpRequest.BodyPublishers.ofString(body));
        var response = HttpClient.newHttpClient().send(request.build(), HttpResponse.BodyHandlers.ofString());
        if (response.statusCode() != 200) throw new AssertionError(response.statusCode());
        return response.body();
    }

    public static void main(String[] args) throws Exception {
        var ip = args[0];
        var key = Pairing.INSTANCE.key("00112233445566778899aabbccddeeff");
        var sealed = Pairing.INSTANCE.seal(key, "offer", "v=0 offer");
        assert Pairing.INSTANCE.unseal(key, "offer", sealed).equals("v=0 offer");
        try {
            Pairing.INSTANCE.unseal(key, "answer", sealed);
            throw new AssertionError("an offer was accepted as an answer");
        } catch (Exception expected) {
            // Kotlin declares no checked exceptions, so match the type by hand.
            assert expected instanceof javax.crypto.AEADBadTagException : expected;
        }
        try (var host = new PhoneHost(ip, false, "Test Phone!")) {
            host.start();
            var viewer = new Signaling();
            var found = viewer.discover();
            assert found.equals(ip + " pin TestPhone") : "discovery: " + found;
            assert viewer.mode(ip).equals("pin");
            assert viewer.exchange(ip, "").equals("error:invitation");
            host.publish(sealed);
            assert viewer.exchange(ip, "").equals(sealed);
            var answer = "B".repeat(2048);
            assert viewer.exchange(ip, answer).isEmpty();
            assert host.takeAnswer().equals(answer);
            assert host.takeAnswer() == null;

            // The desktop's --view mode reaches the same host.
            var desktop = new ProcessBuilder("target/release/mira-desktop", "--view", ip)
                    .redirectError(ProcessBuilder.Redirect.INHERIT).start();
            try {
                var base = desktop.inputReader().readLine().split(" ")[1].replace("watch", "");
                assert control(base, "mode", null).equals("pin");
                assert control(base, "viewer/offer", null).equals(sealed);
                control(base, "viewer/answer", answer);
                assert host.takeAnswer().equals(answer);
            } finally {
                desktop.destroy();
                desktop.waitFor(5, TimeUnit.SECONDS);
            }
            host.withdraw();
            assert viewer.exchange(ip, "").equals("error:invitation");
        }
        System.out.println("Phone host round trip passed");
    }
}
