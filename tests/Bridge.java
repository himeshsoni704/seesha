import java.net.URI;
import java.net.http.*;
import org.mira.cast.Signaling;

class Bridge {
    static String control(String base, String path, String body) throws Exception {
        var req = HttpRequest.newBuilder(URI.create(base + path)).header("X-Mira", "1")
                .version(HttpClient.Version.HTTP_1_1);
        if (body != null) req.POST(HttpRequest.BodyPublishers.ofString(body));
        var response = HttpClient.newHttpClient().send(req.build(), HttpResponse.BodyHandlers.ofString());
        if (response.statusCode() != 200) throw new AssertionError(response.statusCode());
        return response.body();
    }

    public static void main(String[] args) throws Exception {
        var process = new ProcessBuilder("target/release/mira-desktop", args[0])
                .redirectError(ProcessBuilder.Redirect.INHERIT).start();
        try {
            String base = process.inputReader().readLine().split(" ")[1];
            var client = new Signaling();
            var found = client.discover();
            assert found.startsWith(args[0] + " pin ") : "discovery: " + found;
            assert client.mode(args[0]).equals("pin");
            String offer = "A".repeat(2048), answer = "B".repeat(2048);
            control(base, "offer", offer);
            assert client.exchange(args[0], "").equals(offer);
            assert client.exchange(args[0], answer).isEmpty();
            assert control(base, "answer", null).equals(answer);
            control(base, "stop", "");
            assert client.exchange(args[0], "").equals("error:invitation");
            for (String invalid : new String[]{"127.0.0.1", "192.168.1.256", "10.0.0.1:80", "example.com"})
                assert client.exchange(invalid, "").equals("error:address");
            System.out.println("Kotlin bridge round trip passed");
        } finally {
            process.destroy();
        }
    }
}
